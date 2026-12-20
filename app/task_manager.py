"""Lightweight thread-safe background task manager for long-running GameChronicle operations.

Features:
- Automatic deduplication (`dedup_key`) so repeated clicks never spawn duplicate concurrent jobs.
- Cooperative cancellation (`cancel(task_id)` + `TaskCancelledError`) for both queued and running jobs.
- Live progress streaming polled by the collapsible floating task dock.
"""
from __future__ import annotations

import secrets
import threading
import time
from concurrent.futures import Future, ThreadPoolExecutor
from datetime import datetime
from typing import Any, Callable


_CURRENT_TASK_LOCAL = threading.local()


def _now_iso() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


class TaskCancelledError(BaseException):
    """Raised inside a background worker when the user cancels the task.

    Inherits from BaseException (mirroring asyncio.CancelledError) so broad
    `except Exception:` fault-tolerance loops unwind immediately while `finally:`
    and `with` context managers still release locks/files cleanly.
    """


class TaskReporter:
    """Passed to background job callables so they can stream progress and honor cancellation."""

    def __init__(self, manager: "TaskManager", task_id: str, cancel_event: threading.Event) -> None:
        self._mgr = manager
        self._id = task_id
        self._cancel_event = cancel_event

    def is_cancelled(self) -> bool:
        return self._cancel_event.is_set()

    @property
    def cancel_event(self) -> threading.Event:
        return self._cancel_event

    def check_cancelled(self) -> None:
        if self._cancel_event.is_set():
            raise TaskCancelledError("任务已被用户撤销")

    def update(
        self,
        progress: int | None = None,
        detail: str | None = None,
        title: str | None = None,
    ) -> None:
        self.check_cancelled()
        self._mgr._update(self._id, progress=progress, detail=detail, title=title)

    def warn(self, message: str, failed_id: int | None = None) -> None:
        """Record a non-fatal warning / timeout / partial failure so the floating task dock surfaces it live."""
        self._mgr._add_warning(self._id, message, failed_id=failed_id)

    def set_retry_kind(self, retry_kind: str) -> None:
        """Declare which targeted retry handler should re-run failed_ids for this task."""
        self._mgr._set_retry_kind(self._id, retry_kind)


class TaskManager:
    def __init__(self, max_workers: int = 2, max_history: int = 16) -> None:
        self._lock = threading.RLock()
        self._tasks: dict[str, dict[str, Any]] = {}
        self._cancel_events: dict[str, threading.Event] = {}
        self._event_to_tid: dict[int, str] = {}
        self._futures: dict[str, Future[Any]] = {}
        self._order: list[str] = []
        self._max_history = max_history
        self._pool = ThreadPoolExecutor(max_workers=max_workers, thread_name_prefix="gc-bg-task")

    def get_current_task_id(self) -> str | None:
        tid = getattr(_CURRENT_TASK_LOCAL, "task_id", None)
        return str(tid) if tid else None

    def bind_current_task(self, task_id: str | None) -> str | None:
        prev = getattr(_CURRENT_TASK_LOCAL, "task_id", None)
        _CURRENT_TASK_LOCAL.task_id = str(task_id) if task_id else None
        return str(prev) if prev else None

    def record_ai_usage(
        self,
        *,
        tokens_in: int = 0,
        tokens_out: int = 0,
        tokens_thought: int = 0,
        search_used: bool = False,
        model: str = "",
        cancel_event: Any = None,
    ) -> None:
        """Attribute an LLM call's token & search consumption to the active background task (thread-safe)."""
        with self._lock:
            tid: str | None = None
            if cancel_event is not None:
                tid = self._event_to_tid.get(id(cancel_event))
            if not tid:
                tid = getattr(_CURRENT_TASK_LOCAL, "task_id", None)
            if not tid:
                running_ids = [
                    xid for xid in self._order
                    if (self._tasks.get(xid) or {}).get("status") == "running"
                ]
                if len(running_ids) == 1:
                    tid = running_ids[0]
            if not tid:
                return
            t = self._tasks.get(tid)
            if not t:
                return
            u = t.setdefault(
                "ai_usage",
                {
                    "calls": 0,
                    "tokens_in": 0,
                    "tokens_out": 0,
                    "tokens_thought": 0,
                    "search_calls": 0,
                    "models": [],
                },
            )
            u["calls"] = int(u.get("calls") or 0) + 1
            u["tokens_in"] = int(u.get("tokens_in") or 0) + max(0, int(tokens_in or 0))
            u["tokens_out"] = int(u.get("tokens_out") or 0) + max(0, int(tokens_out or 0))
            u["tokens_thought"] = int(u.get("tokens_thought") or 0) + max(0, int(tokens_thought or 0))
            if search_used:
                u["search_calls"] = int(u.get("search_calls") or 0) + 1
            m_clean = str(model or "").strip()
            if m_clean:
                ms = list(u.get("models") or [])
                if m_clean not in ms:
                    ms.append(m_clean)
                    u["models"] = ms[:4]
            t["_heartbeat_ts"] = time.monotonic()
            t["updated_at"] = _now_iso()

    def submit(
        self,
        kind: str,
        title: str,
        fn: Callable[[TaskReporter], Any],
        detail: str = "准备中...",
        indeterminate: bool = False,
        refresh_hint: str = "all",
        dedup_key: str | None = None,
        stall_threshold: int = 25,
    ) -> dict[str, Any]:
        dkey = (dedup_key if dedup_key is not None else f"{kind}:{title}").strip()
        with self._lock:
            # Deduplicate against any active task sharing the same semantic key
            # (for mutating jobs like app_update/rollback/sync, also block overlap while cancel is still unwinding)
            if dkey:
                for existing_id in self._order:
                    et = self._tasks.get(existing_id)
                    if et and et["status"] in ("queued", "running") and et.get("dedup_key") == dkey:
                        if not et.get("cancel_requested") or kind in (
                            "app_update",
                            "app_rollback",
                            "platform_sync",
                            "ai_merge_apply",
                            "rinne_model_dl",
                            "rinne_asr_install",
                            "rinne_voice_bake",
                            "rinne_dynamic_bake",
                            "rinne_voice_pack_install",
                        ):
                            snap = self._snapshot_locked(et)
                            snap["deduplicated"] = True
                            return snap

            tid = secrets.token_hex(6)
            now = _now_iso()
            now_ts = time.monotonic()
            cancel_ev = threading.Event()
            task: dict[str, Any] = {
                "id": tid,
                "kind": kind,
                "dedup_key": dkey,
                "title": title,
                "status": "queued",  # queued | running | done | error | cancelled
                "progress": 0,
                "indeterminate": bool(indeterminate),
                "stall_threshold": max(15, int(stall_threshold or 25)),
                "detail": detail,
                "refresh_hint": refresh_hint,
                "cancel_requested": False,
                "deduplicated": False,
                "result": None,
                "error": "",
                "warnings": [],
                "warning_count": 0,
                "failed_ids": [],
                "retry_kind": "",
                "ai_usage": {
                    "calls": 0,
                    "tokens_in": 0,
                    "tokens_out": 0,
                    "tokens_thought": 0,
                    "search_calls": 0,
                    "models": [],
                },
                "created_at": now,
                "updated_at": now,
                "finished_at": "",
                "_started_ts": now_ts,
                "_heartbeat_ts": now_ts,
            }
            self._tasks[tid] = task
            self._cancel_events[tid] = cancel_ev
            self._event_to_tid[id(cancel_ev)] = tid
            self._order.insert(0, tid)
            self._trim_locked()
            snapshot = self._snapshot_locked(task)

        def _mark_cancelled() -> None:
            with self._lock:
                t = self._tasks.get(tid)
                if t and t["status"] not in ("done", "error"):
                    t["status"] = "cancelled"
                    t["cancel_requested"] = True
                    t["indeterminate"] = False
                    t["detail"] = "已撤销"
                    t["finished_at"] = _now_iso()
                    t["updated_at"] = t["finished_at"]

        def _runner() -> None:
            reporter = TaskReporter(self, tid, cancel_ev)
            prev_tid = self.bind_current_task(tid)
            try:
                if cancel_ev.is_set():
                    _mark_cancelled()
                    return
                with self._lock:
                    t = self._tasks.get(tid)
                    if not t or t["status"] == "cancelled" or cancel_ev.is_set():
                        _mark_cancelled()
                        return
                    t["status"] = "running"
                    now_ts = time.monotonic()
                    t["_started_ts"] = now_ts
                    t["_heartbeat_ts"] = now_ts
                    t["updated_at"] = _now_iso()

                res = fn(reporter)
                if cancel_ev.is_set():
                    _mark_cancelled()
                    return

                with self._lock:
                    t = self._tasks.get(tid)
                    if t and t["status"] != "cancelled":
                        t["status"] = "done"
                        t["progress"] = 100
                        t["indeterminate"] = False
                        t["result"] = res
                        t["finished_at"] = _now_iso()
                        t["updated_at"] = t["finished_at"]
                        if isinstance(res, dict) and res.get("summary_text"):
                            t["detail"] = str(res["summary_text"])
            except TaskCancelledError:
                _mark_cancelled()
            except Exception as exc:
                if cancel_ev.is_set():
                    _mark_cancelled()
                else:
                    with self._lock:
                        t = self._tasks.get(tid)
                        if t:
                            t["status"] = "error"
                            t["indeterminate"] = False
                            t["error"] = str(exc) or exc.__class__.__name__
                            t["detail"] = f"失败：{t['error']}"
                            t["finished_at"] = _now_iso()
                            t["updated_at"] = t["finished_at"]
            finally:
                self.bind_current_task(prev_tid)
                with self._lock:
                    t = self._tasks.get(tid)
                    if t and t["status"] in ("queued", "running"):
                        t["status"] = "cancelled" if cancel_ev.is_set() else "error"
                        t["indeterminate"] = False
                        if not t.get("error") and t["status"] == "error":
                            t["error"] = "任务异常中止"
                            t["detail"] = "失败：任务异常中止"
                        t["finished_at"] = _now_iso()
                        t["updated_at"] = t["finished_at"]
                    self._cancel_events.pop(tid, None)
                    self._event_to_tid.pop(id(cancel_ev), None)
                    self._futures.pop(tid, None)
                    self._trim_locked()

        with self._lock:
            t_cur = self._tasks.get(tid)
            if t_cur and t_cur["status"] == "queued":
                fut = self._pool.submit(_runner)
                self._futures[tid] = fut
        return snapshot

    def cancel(self, task_id: str) -> dict[str, Any] | None:
        """Cancel a queued task immediately or request cooperative stop for a running task."""
        with self._lock:
            t = self._tasks.get(task_id)
            if not t:
                return None
            if t["status"] in ("done", "error", "cancelled"):
                return self._snapshot_locked(t)

            ev = self._cancel_events.get(task_id)
            if ev is not None:
                ev.set()
            t["cancel_requested"] = True
            now = _now_iso()

            fut = self._futures.get(task_id)
            if t["status"] == "queued":
                if fut is not None:
                    fut.cancel()
                t["status"] = "cancelled"
                t["indeterminate"] = False
                t["detail"] = "已撤销"
                t["finished_at"] = now
                t["updated_at"] = now
                self._cancel_events.pop(task_id, None)
                if ev is not None:
                    self._event_to_tid.pop(id(ev), None)
                self._futures.pop(task_id, None)
                self._trim_locked()
            else:
                t["detail"] = "正在撤销当前步骤..."
                t["updated_at"] = now
            return self._snapshot_locked(t)

    def _update(
        self,
        task_id: str,
        progress: int | None = None,
        detail: str | None = None,
        title: str | None = None,
    ) -> None:
        with self._lock:
            t = self._tasks.get(task_id)
            if not t or t.get("cancel_requested") or t["status"] == "cancelled":
                return
            if progress is not None:
                t["progress"] = max(0, min(100, int(progress)))
                t["indeterminate"] = False
            if detail is not None:
                t["detail"] = str(detail)
            if title is not None:
                t["title"] = str(title)
            t["_heartbeat_ts"] = time.monotonic()
            t["updated_at"] = _now_iso()

    def _set_retry_kind(self, task_id: str, retry_kind: str) -> None:
        with self._lock:
            t = self._tasks.get(task_id)
            if t:
                t["retry_kind"] = str(retry_kind or "").strip()

    def _add_warning(self, task_id: str, message: str, failed_id: int | None = None) -> None:
        msg = str(message or "").strip()
        if not msg:
            return
        with self._lock:
            t = self._tasks.get(task_id)
            if not t:
                return
            t["warning_count"] = int(t.get("warning_count") or 0) + 1
            ws = list(t.get("warnings") or [])
            stamp = datetime.now().strftime("%H:%M:%S")
            ws.append(f"[{stamp}] {msg[:200]}")
            t["warnings"] = ws[-200:]
            if failed_id is not None:
                fids = list(t.get("failed_ids") or [])
                fid_i = int(failed_id)
                if fid_i not in fids:
                    fids.append(fid_i)
                    t["failed_ids"] = fids[:500]
            t["_heartbeat_ts"] = time.monotonic()
            t["updated_at"] = _now_iso()

    def _snapshot_locked(self, task: dict[str, Any]) -> dict[str, Any]:
        now_ts = time.monotonic()
        st_ts = float(task.get("_started_ts") or now_ts)
        hb_ts = float(task.get("_heartbeat_ts") or st_ts)
        snap = {k: v for k, v in task.items() if not k.startswith("_")}
        if isinstance(snap.get("warnings"), list):
            snap["warnings"] = list(snap["warnings"])
        if isinstance(snap.get("failed_ids"), list):
            snap["failed_ids"] = list(snap["failed_ids"])
        if isinstance(snap.get("ai_usage"), dict):
            u_src = snap["ai_usage"]
            snap["ai_usage"] = {
                **u_src,
                "models": list(u_src.get("models") or []),
            }
        if task.get("status") == "running":
            snap["elapsed_seconds"] = max(0, int(now_ts - st_ts))
            snap["stalled_seconds"] = max(0, int(now_ts - hb_ts))
        else:
            snap["elapsed_seconds"] = 0
            snap["stalled_seconds"] = 0
        return snap

    def _trim_locked(self) -> None:
        finished_ids = [
            tid for tid in self._order
            if self._tasks.get(tid, {}).get("status") in ("done", "error", "cancelled")
        ]
        if len(finished_ids) > self._max_history:
            drop = set(finished_ids[self._max_history:])
            for tid in drop:
                self._tasks.pop(tid, None)
                self._cancel_events.pop(tid, None)
                self._futures.pop(tid, None)
            self._order = [tid for tid in self._order if tid not in drop]

    def get_task(self, task_id: str) -> dict[str, Any] | None:
        with self._lock:
            t = self._tasks.get(task_id)
            return self._snapshot_locked(t) if t else None

    def active_count(self) -> int:
        with self._lock:
            return sum(1 for t in self._tasks.values() if t.get("status") in ("queued", "running"))

    def list_tasks(self) -> list[dict[str, Any]]:
        with self._lock:
            return [self._snapshot_locked(self._tasks[tid]) for tid in self._order if tid in self._tasks]

    def dismiss(self, task_id: str) -> bool:
        with self._lock:
            t = self._tasks.get(task_id)
            if not t or t["status"] in ("queued", "running"):
                return False
            self._tasks.pop(task_id, None)
            self._cancel_events.pop(task_id, None)
            self._futures.pop(task_id, None)
            self._order = [x for x in self._order if x != task_id]
            return True

    def clear_finished(self) -> int:
        with self._lock:
            keep = []
            removed = 0
            for tid in self._order:
                t = self._tasks.get(tid)
                if not t:
                    continue
                if t["status"] in ("queued", "running"):
                    keep.append(tid)
                else:
                    self._tasks.pop(tid, None)
                    self._cancel_events.pop(tid, None)
                    self._futures.pop(tid, None)
                    removed += 1
            self._order = keep
            return removed

    def shutdown(self) -> None:
        """Cancel all active background tasks and release the executor without blocking exit."""
        with self._lock:
            for ev in self._cancel_events.values():
                try:
                    ev.set()
                except Exception:
                    pass
        try:
            self._pool.shutdown(wait=False, cancel_futures=True)
        except Exception:
            pass


task_manager = TaskManager(max_workers=4)
