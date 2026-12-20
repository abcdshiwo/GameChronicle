"""GameChronicle Guild System: 200 Built-in Titles, 75 Software Achievements & AI Exclusive Title Generator."""
from __future__ import annotations

import json
import re
import threading
import zlib
from collections import defaultdict
from datetime import date
from typing import Any

from app import ai_service, db
from app.config import DATA_DIR, is_demo_or_trial_game

_NON_CORE_RE = re.compile(r"[^\u4e00-\u9fff\u3040-\u30ffa-zA-Z0-9]+")
_GUILD_LOCK = threading.RLock()


def normalize_title_core(text: str) -> str:
    """Strip emojis, spaces, and punctuation to strictly deduplicate titles."""
    return _NON_CORE_RE.sub("", str(text or "")).lower()


# =========================================================================
# 200 BUILT-IN TITLES (Strictly curated, 100% unique, data-driven rules)
# Rule formats:
#   ("total_hours", threshold)
#   ("max_single_hours", threshold)
#   ("plat_hours", platform_name, threshold)
#   ("plat_games", platform_name, threshold)
#   ("active_plats", threshold)
#   ("sub_games", sub_platform, threshold)
#   ("sub_hours", sub_platform, threshold)
#   ("emu_games", threshold)
#   ("emu_subs", threshold)
#   ("era_games", decade_int, threshold)
#   ("all_5_eras", 1)
#   ("franchise_hours", regex_pattern, threshold_hours)
#   ("franchise_games", regex_pattern, threshold_count)
#   ("genre_hours", genre_name, threshold_hours)
#   ("ach_unlocked", threshold)
#   ("rare_ach", threshold)
#   ("completed", threshold)
#   ("perfect", threshold)
#   ("total_games", threshold)
#   ("reviews", threshold)
#   ("screenshots", threshold)
#   ("highlights", threshold)
#   ("videos", threshold)
#   ("sessions", threshold)
#   ("year_2026_hours", threshold)
#   ("year_2026_games", threshold)
#   ("late_night", threshold)
#   ("streak_days", threshold)
#   ("interaction", stat_key, threshold)
#   ("hof_filled", threshold)
#   ("multi_plat_games", threshold)
#   ("always", 1)
# =========================================================================

_RAW_BUILTIN_TITLES: list[tuple[str, str, str, str, str, tuple[Any, ...]]] = [
    # --- 1. 时长里程碑 (20) ---
    ("t_hrs_0", "🌱 初出茅庐的游戏旅人", "时长里程碑", "R", "初始冒险称号，开启你的游戏编年史", ("always", 1)),
    ("t_hrs_10", "🎮 手柄热身新人", "时长里程碑", "R", "全平台累计游玩 ≥ 10 小时", ("total_hours", 10)),
    ("t_hrs_50", "🧭 新手村毕业冒险家", "时长里程碑", "R", "全平台累计游玩 ≥ 50 小时", ("total_hours", 50)),
    ("t_hrs_100", "⭐ 百时次元行者", "时长里程碑", "R", "全平台累计游玩 ≥ 100 小时", ("total_hours", 100)),
    ("t_hrs_200", "🔥 深夜手柄不眠者", "时长里程碑", "R", "全平台累计游玩 ≥ 200 小时", ("total_hours", 200)),
    ("t_hrs_300", "🗺 异世界常客", "时长里程碑", "SR", "全平台累计游玩 ≥ 300 小时", ("total_hours", 300)),
    ("t_hrs_500", "⚔ 五百时老练猎手", "时长里程碑", "SR", "全平台累计游玩 ≥ 500 小时", ("total_hours", 500)),
    ("t_hrs_750", "🛡 资深手柄骑士", "时长里程碑", "SR", "全平台累计游玩 ≥ 750 小时", ("total_hours", 750)),
    ("t_hrs_1000", "🌟 千时异界冒险家", "时长里程碑", "SR", "全平台累计游玩 ≥ 1,000 小时", ("total_hours", 1000)),
    ("t_hrs_1500", "🌌 星海远征旅人", "时长里程碑", "SR", "全平台累计游玩 ≥ 1,500 小时", ("total_hours", 1500)),
    ("t_hrs_2000", "⚡ 两千时次元漫游者", "时长里程碑", "SSR", "全平台累计游玩 ≥ 2,000 小时", ("total_hours", 2000)),
    ("t_hrs_2500", "🏅 电子世界见证者", "时长里程碑", "SSR", "全平台累计游玩 ≥ 2,500 小时", ("total_hours", 2500)),
    ("t_hrs_3000", "👑 三千小时次元旅人", "时长里程碑", "SSR", "全平台累计游玩 ≥ 3,000 小时", ("total_hours", 3000)),
    ("t_hrs_3500", "💫 银翼时空领航员", "时长里程碑", "SSR", "全平台累计游玩 ≥ 3,500 小时", ("total_hours", 3500)),
    ("t_hrs_4000", "🔱 四千小时游戏宗师", "时长里程碑", "SSR", "全平台累计游玩 ≥ 4,000 小时", ("total_hours", 4000)),
    ("t_hrs_5000", "🌠 五千时殿堂传奇", "时长里程碑", "UR", "全平台累计游玩 ≥ 5,000 小时", ("total_hours", 5000)),
    ("t_hrs_7500", "🪐 七千五百时星界霸主", "时长里程碑", "UR", "全平台累计游玩 ≥ 7,500 小时", ("total_hours", 7500)),
    ("t_hrs_10000", "♾ 万时永恒游戏之神", "时长里程碑", "UR", "全平台累计游玩 ≥ 10,000 小时", ("total_hours", 10000)),
    ("t_one_100", "💎 单作百时死忠粉", "时长里程碑", "SR", "任意单款游戏累计 ≥ 100 小时", ("max_single_hours", 100)),
    ("t_one_300", "🔥 三百小时真爱本命", "时长里程碑", "SSR", "任意单款游戏累计 ≥ 300 小时", ("max_single_hours", 300)),

    # --- 2. 平台制霸 (28) ---
    ("t_pl_st_50", "💨 G胖入门信徒", "平台制霸", "R", "Steam 平台累计游玩 ≥ 50 小时", ("plat_hours", "Steam", 50)),
    ("t_pl_st_200", "🚂 蒸汽动力先驱", "平台制霸", "SR", "Steam 平台累计游玩 ≥ 200 小时", ("plat_hours", "Steam", 200)),
    ("t_pl_st_500", "⚙ 蒸汽时代领主", "平台制霸", "SR", "Steam 平台累计游玩 ≥ 500 小时", ("plat_hours", "Steam", 500)),
    ("t_pl_st_1000", "👑 蒸汽千时大元帅", "平台制霸", "SSR", "Steam 平台累计游玩 ≥ 1,000 小时", ("plat_hours", "Steam", 1000)),
    ("t_pl_st_g100", "🛒 夏促剁手达人", "平台制霸", "R", "Steam 库收录 ≥ 100 款游戏", ("plat_games", "Steam", 100)),
    ("t_pl_st_g500", "🏰 G胖黄金大库主", "平台制霸", "SSR", "Steam 库收录 ≥ 500 款游戏", ("plat_games", "Steam", 500)),
    ("t_pl_ns_50", "🔴 红蓝手柄爱好者", "平台制霸", "R", "Switch / NS2 累计游玩 ≥ 50 小时", ("plat_hours", "Switch / NS2", 50)),
    ("t_pl_ns_200", "🎈 任氏世界旅人", "平台制霸", "SR", "Switch / NS2 累计游玩 ≥ 200 小时", ("plat_hours", "Switch / NS2", 200)),
    ("t_pl_ns_500", "⭐ 任天堂忠实玩家", "平台制霸", "SR", "Switch / NS2 累计游玩 ≥ 500 小时", ("plat_hours", "Switch / NS2", 500)),
    ("t_pl_ns_1000", "👑 红帽千时守护者", "平台制霸", "SSR", "Switch / NS2 累计游玩 ≥ 1,000 小时", ("plat_hours", "Switch / NS2", 1000)),
    ("t_pl_ns_g50", "🎴 卡带装满一抽屉", "平台制霸", "SR", "Switch / NS2 收录 ≥ 50 款游戏", ("plat_games", "Switch / NS2", 50)),
    ("t_pl_ns_g150", "🧳 掌机百游藏书阁", "平台制霸", "SSR", "Switch / NS2 收录 ≥ 150 款游戏", ("plat_games", "Switch / NS2", 150)),
    ("t_pl_ps_50", "🔵 蓝色信仰新人", "平台制霸", "R", "PlayStation 累计游玩 ≥ 50 小时", ("plat_hours", "PlayStation", 50)),
    ("t_pl_ps_200", "🎮 索尼大法好使徒", "平台制霸", "SR", "PlayStation 累计游玩 ≥ 200 小时", ("plat_hours", "PlayStation", 200)),
    ("t_pl_ps_500", "💠 蓝光次世代先锋", "平台制霸", "SR", "PlayStation 累计游玩 ≥ 500 小时", ("plat_hours", "PlayStation", 500)),
    ("t_pl_ps_1000", "👑 蓝星千时白金骑士", "平台制霸", "SSR", "PlayStation 累计游玩 ≥ 1,000 小时", ("plat_hours", "PlayStation", 1000)),
    ("t_pl_ps_g100", "💿 蓝盘百作收藏家", "平台制霸", "SR", "PlayStation 收录 ≥ 100 款游戏", ("plat_games", "PlayStation", 100)),
    ("t_pl_ps_g300", "🏛 PS 殿堂三百杰", "平台制霸", "SSR", "PlayStation 收录 ≥ 300 款游戏", ("plat_games", "PlayStation", 300)),
    ("t_pl_xb_30", "🟢 绿盒畅玩会员", "平台制霸", "R", "Xbox / XGP 累计游玩 ≥ 30 小时", ("plat_hours", "Xbox / XGP", 30)),
    ("t_pl_xb_100", "🟩 西瓜皮百时玩家", "平台制霸", "SR", "Xbox / XGP 累计游玩 ≥ 100 小时", ("plat_hours", "Xbox / XGP", 100)),
    ("t_pl_ep_30", "🎁 每周四准时喜加一", "平台制霸", "R", "Epic Games 累计游玩 ≥ 30 小时", ("plat_hours", "Epic Games", 30)),
    ("t_pl_ep_100", "🛍 Epic 百时真香党", "平台制霸", "SR", "Epic Games 累计游玩 ≥ 100 小时", ("plat_hours", "Epic Games", 100)),
    ("t_pl_ep_g100", "📦 免费喜加一百连", "平台制霸", "SR", "Epic Games 收录 ≥ 100 款游戏", ("plat_games", "Epic Games", 100)),
    ("t_pl_gog_20", "💿 无加密怀旧派", "平台制霸", "R", "GOG 累计游玩 ≥ 20 小时", ("plat_hours", "GOG", 20)),
    ("t_pl_ubi_20", "🗼 育碧爬塔观光客", "平台制霸", "R", "Ubisoft 累计游玩 ≥ 20 小时", ("plat_hours", "Ubisoft", 20)),
    ("t_pl_multi3", "🔀 三栖跨平台旅人", "平台制霸", "R", "同时在 ≥ 3 个平台留下游玩记录", ("active_plats", 3)),
    ("t_pl_multi6", "🌌 全世代全平台制霸者", "平台制霸", "SSR", "同时在 ≥ 6 个平台留下游玩记录", ("active_plats", 6)),
    ("t_pl_multi9", "🌐 九界主机大一统", "平台制霸", "UR", "同时在 ≥ 9 个平台留下游玩记录", ("active_plats", 9)),

    # --- 3. 复古考古 (26) ---
    ("t_emu_fc", "📼 红白机像素启蒙者", "复古考古", "R", "收录 FC 模拟器游戏 ≥ 5 款", ("sub_games", "FC", 5)),
    ("t_emu_sfc", "🟣 16位超任黄金党", "复古考古", "R", "收录 SFC 模拟器游戏 ≥ 5 款", ("sub_games", "SFC", 5)),
    ("t_emu_md", "🔵 世嘉MD铁血战士", "复古考古", "R", "收录 MD 模拟器游戏 ≥ 5 款", ("sub_games", "MD", 5)),
    ("t_emu_gb", "🟩 点阵绿屏怀旧者", "复古考古", "R", "收录 GB / GBC 模拟器游戏 ≥ 5 款", ("sub_games", "GB / GBC", 5)),
    ("t_emu_gba", "💜 掌中32位经典党", "复古考古", "R", "收录 GBA 模拟器游戏 ≥ 3 款", ("sub_games", "GBA", 3)),
    ("t_emu_ps1", "🩶 多边形初代开拓者", "复古考古", "SR", "收录 PS1 模拟器游戏 ≥ 10 款", ("sub_games", "PS1", 10)),
    ("t_emu_ps2", "🖤 黑匣子黄金年代", "复古考古", "SR", "收录 PS2 模拟器游戏 ≥ 10 款", ("sub_games", "PS2", 10)),
    ("t_emu_ss", "🪐 土星二次元遗民", "复古考古", "SR", "收录 SS 模拟器游戏 ≥ 10 款", ("sub_games", "SS", 10)),
    ("t_emu_ss50", "💫 土星百年博物馆长", "复古考古", "SSR", "收录 SS 模拟器游戏 ≥ 50 款", ("sub_games", "SS", 50)),
    ("t_emu_dc", "🌀 蚊香机追梦人", "复古考古", "SR", "收录 DC 模拟器游戏 ≥ 10 款", ("sub_games", "DC", 10)),
    ("t_emu_ngc", "🟪 紫方块精品藏家", "复古考古", "R", "收录 NGC 模拟器游戏 ≥ 3 款", ("sub_games", "NGC", 3)),
    ("t_emu_wii", "🤍 体感白盒收藏者", "复古考古", "SR", "收录 Wii 模拟器游戏 ≥ 10 款", ("sub_games", "Wii", 10)),
    ("t_emu_wiiu", "🩵 任天堂遗珠守望者", "复古考古", "R", "收录 Wii U 模拟器游戏 ≥ 1 款", ("sub_games", "Wii U", 1)),
    ("t_emu_nds", "📱 双屏触控回忆录", "复古考古", "R", "收录 NDS 模拟器游戏 ≥ 3 款", ("sub_games", "NDS", 3)),
    ("t_emu_3ds", "🕶 裸眼3D时光客", "复古考古", "R", "收录 3DS 模拟器游戏 ≥ 1 款", ("sub_games", "3DS", 1)),
    ("t_emu_psp", "🖤 掌上大屏经典派", "复古考古", "R", "收录 PSP 模拟器游戏 ≥ 3 款", ("sub_games", "PSP", 3)),
    ("t_emu_arc", "🕹 街机厅投币霸王", "复古考古", "SR", "收录街机 Arcade 游戏 ≥ 10 款", ("sub_games", "街机 Arcade", 10)),
    ("t_emu_arc_h", "🪙 街机一币通关魂", "复古考古", "SR", "街机 Arcade 累计游玩 ≥ 3 小时", ("sub_hours", "街机 Arcade", 3)),
    ("t_emu_g20", "🕹 模拟器新手藏家", "复古考古", "R", "复古模拟器库收录 ≥ 20 款", ("emu_games", 20)),
    ("t_emu_g100", "👾 复古主机考古学家", "复古考古", "SR", "复古模拟器库收录 ≥ 100 款", ("emu_games", 100)),
    ("t_emu_g300", "🏛 三百卡带时光馆长", "复古考古", "SSR", "复古模拟器库收录 ≥ 300 款", ("emu_games", 300)),
    ("t_emu_sub5", "🔌 五代机种通吃王", "复古考古", "SR", "收录 ≥ 5 个不同复古模拟器机种", ("emu_subs", 5)),
    ("t_emu_sub10", "⚡ 十机种全史收藏家", "复古考古", "SSR", "收录 ≥ 10 个不同复古模拟器机种", ("emu_subs", 10)),
    ("t_era_80", "📼 八十年代像素旅人", "复古考古", "R", "收录 1980s 游戏 ≥ 3 款", ("era_games", 1980, 3)),
    ("t_era_90", "📀 九十年代黄金记忆", "复古考古", "SR", "收录 1990s 游戏 ≥ 20 款", ("era_games", 1990, 20)),
    ("t_era_all5", "🕰 跨越四十载游戏史", "复古考古", "UR", "同时收录 1980s/1990s/2000s/2010s/2020s 全部五个年代", ("all_5_eras", 1)),

    # --- 4. 经典游戏系列本命彩蛋 (66) ---
    ("t_fr_zelda", "🗡 海拉鲁常驻居民", "系列本命", "SSR", "《塞尔达传说》系列累计游玩 ≥ 10 小时", ("franchise_hours", r"zelda|ゼルダ|塞尔达|萨尔达", 10)),
    ("t_fr_zelda100", "🔺 黄金三角圣剑勇者", "系列本命", "UR", "《塞尔达传说》系列累计游玩 ≥ 100 小时", ("franchise_hours", r"zelda|ゼルダ|塞尔达|萨尔达", 100)),
    ("t_fr_mario", "🍄 蘑菇王国水管工", "系列本命", "SR", "《马力欧》系列累计游玩 ≥ 10 小时", ("franchise_hours", r"mario|マリオ|马力欧|马里奥|马力奥", 10)),
    ("t_fr_poke", "⚡ 冠军之路训练家", "系列本命", "SR", "《宝可梦》系列累计游玩 ≥ 10 小时", ("franchise_hours", r"pok[eé]mon|ポケモン|ポケットモンスター|宝可梦|口袋妖怪", 10)),
    ("t_fr_ac", "🍃 无人岛五星岛主", "系列本命", "SSR", "《动物森友会》累计游玩 ≥ 30 小时", ("franchise_hours", r"动物森友会|どうぶつの森|animal crossing", 30)),
    ("t_fr_xeno", "⚔ 莫纳德预知者", "系列本命", "SR", "《异度神剑》系列累计游玩 ≥ 20 小时", ("franchise_hours", r"xenoblade|异度神剑|ゼノブレイド", 20)),
    ("t_fr_kirby", "🩷 噗噗噗星粉红恶魔", "系列本命", "SR", "《星之卡比》系列累计游玩 ≥ 5 小时", ("franchise_hours", r"kirby|カービィ|星之卡比", 5)),
    ("t_fr_fe", "♟ 炎之纹章军师", "系列本命", "SR", "《火焰纹章》系列累计游玩 ≥ 10 小时", ("franchise_hours", r"fire emblem|火焰纹章|ファイアーエムブレム", 10)),
    ("t_fr_metroid", "🚀 宇宙赏金猎人萨姆斯", "系列本命", "SR", "《银河战士》系列累计游玩 ≥ 5 小时", ("franchise_hours", r"metroid|メトロイド|银河战士", 5)),
    ("t_fr_smash", "🥊 终极乱斗命魂斗士", "系列本命", "SR", "《任天堂明星大乱斗》累计游玩 ≥ 15 小时", ("franchise_hours", r"大乱斗|スマッシュブラザーズ|smash bros", 15)),
    ("t_fr_splat", "🦑 蛮颓镇涂地达人", "系列本命", "SR", "《斯普拉遁》系列累计游玩 ≥ 10 小时", ("franchise_hours", r"splatoon|スプラトゥーン|斯普拉遁|喷射战士", 10)),
    ("t_fr_dk", "🍌 咚奇刚丛林之王", "系列本命", "R", "《咚奇刚》系列累计游玩 ≥ 3 小时", ("franchise_hours", r"donkey kong|ドンキーコング|咚奇刚|大金刚", 3)),
    ("t_fr_hm", "🌾 四季牧场经营者", "系列本命", "SR", "《牧场物语》系列累计游玩 ≥ 15 小时", ("franchise_hours", r"牧场物语|牧場物語|story of seasons|harvest moon", 15)),
    ("t_fr_yokai", "👻 樱花新町妖怪侦探", "系列本命", "R", "《妖怪手表》系列累计游玩 ≥ 5 小时", ("franchise_hours", r"妖怪手表|妖怪ウォッチ|yo-kai watch", 5)),
    ("t_fr_mh", "🐉 苍蓝星老猎人", "系列本命", "SSR", "《怪物猎人》系列累计游玩 ≥ 20 小时", ("franchise_hours", r"monster hunter|モンスターハンター|怪物猎人", 20)),
    ("t_fr_mh150", "🦖 古龙讨伐大师猎人", "系列本命", "UR", "《怪物猎人》系列累计游玩 ≥ 150 小时", ("franchise_hours", r"monster hunter|モンスターハンター|怪物猎人", 150)),
    ("t_fr_souls", "🔥 传火褪色者", "系列本命", "SSR", "魂系 / 法环作品累计游玩 ≥ 30 小时", ("franchise_hours", r"elden ring|dark souls|sekiro|bloodborne|demon'?s souls|黑魂|黑暗之魂|只狼|血源|艾尔登", 30)),
    ("t_fr_souls150", "💍 交界地艾尔登之王", "系列本命", "UR", "魂系 / 法环作品累计游玩 ≥ 150 小时", ("franchise_hours", r"elden ring|dark souls|sekiro|bloodborne|demon'?s souls|黑魂|黑暗之魂|只狼|血源|艾尔登", 150)),
    ("t_fr_dmc", "😈 恶魔五月哭华丽连段", "系列本命", "SR", "《鬼泣》系列累计游玩 ≥ 10 小时", ("franchise_hours", r"devil may cry|鬼泣", 10)),
    ("t_fr_bayo", "🦋 暗影魔女贝优妮塔", "系列本命", "SR", "《猎天使魔女》系列累计游玩 ≥ 5 小时", ("franchise_hours", r"bayonetta|猎天使魔女|ベヨネッタ", 5)),
    ("t_fr_gow", "🪓 九界战神奎托斯", "系列本命", "SR", "《战神》系列累计游玩 ≥ 10 小时", ("franchise_hours", r"god of war|战神", 10)),
    ("t_fr_nioh", "👹 战国落命除妖师", "系列本命", "SR", "《仁王 / 卧龙》系列累计游玩 ≥ 10 小时", ("franchise_hours", r"nioh|仁王|wo long|卧龙", 10)),
    ("t_fr_pbz", "🗡 影境孤刃武侠", "系列本命", "SSR", "《影之刃零》累计游玩 ≥ 20 小时", ("franchise_hours", r"影之刃|phantom blade", 20)),
    ("t_fr_hk", "🪲 圣巢小骑士", "系列本命", "SR", "《空洞骑士》系列累计游玩 ≥ 10 小时", ("franchise_hours", r"hollow knight|空洞骑士|silksong", 10)),
    ("t_fr_hades", "🔱 冥界逆行弑神者", "系列本命", "SR", "《黑帝斯》系列累计游玩 ≥ 10 小时", ("franchise_hours", r"\bhades\b|黑帝斯", 10)),
    ("t_fr_celeste", "🍓 塞莱斯特登山客", "系列本命", "R", "拥有或游玩过《蔚蓝 Celeste》", ("franchise_games", r"\bceleste\b|蔚蓝", 1)),
    ("t_fr_ff", "💎 水晶之光守护者", "系列本命", "SR", "《最终幻想》系列累计游玩 ≥ 15 小时", ("franchise_hours", r"final fantasy|最终幻想|ファイナルファンタジー", 15)),
    ("t_fr_dq", "🛡 罗德血脉勇者", "系列本命", "SR", "《勇者斗恶龙》系列累计游玩 ≥ 10 小时", ("franchise_hours", r"dragon quest|勇者斗恶龙|ドラゴンクエスト", 10)),
    ("t_fr_persona", "🎭 心之怪盗团成员", "系列本命", "SSR", "《女神异闻录》系列累计游玩 ≥ 20 小时", ("franchise_hours", r"persona|女神异闻录|女神異聞錄|ペルソナ", 20)),
    ("t_fr_trails", "🧭 塞姆利亚游击士", "系列本命", "SR", "《轨迹》系列累计游玩 ≥ 10 小时", ("franchise_hours", r"trails in the sky|空之轨迹|零之轨迹|碧之轨迹|闪之轨迹|黎之轨迹|界之轨迹|軌跡", 10)),
    ("t_fr_ys", "⛵ 红发冒险家亚特鲁", "系列本命", "SR", "《伊苏》系列累计游玩 ≥ 5 小时", ("franchise_hours", r"\bys\b|伊苏|イース", 5)),
    ("t_fr_witcher", "🐺 凯尔莫罕猎魔人", "系列本命", "SSR", "《巫师》系列累计游玩 ≥ 30 小时", ("franchise_hours", r"witcher|巫师", 30)),
    ("t_fr_tes", "🐉 天际省抓根宝", "系列本命", "SSR", "《上古卷轴》系列累计游玩 ≥ 30 小时", ("franchise_hours", r"elder scrolls|skyrim|上古卷轴|天际", 30)),
    ("t_fr_fallout", "☢ 废土避难所居民", "系列本命", "SR", "《辐射》系列累计游玩 ≥ 10 小时", ("franchise_hours", r"\bfallout\b|辐射", 10)),
    ("t_fr_da", "🐲 灰袍守护者", "系列本命", "SR", "《龙腾世纪》系列累计游玩 ≥ 5 小时", ("franchise_hours", r"dragon age|龙腾世纪", 5)),
    ("t_fr_dd", "🔥 觉醒者屠龙骑士", "系列本命", "SR", "《龙之信条》系列累计游玩 ≥ 15 小时", ("franchise_hours", r"dragon'?s dogma|龙之信条", 15)),
    ("t_fr_bg", "🎲 剑湾博德冒险者", "系列本命", "SR", "《博德之门 / 神界》系列累计游玩 ≥ 10 小时", ("franchise_hours", r"baldur|博德之门|divinity|神界", 10)),
    ("t_fr_kcd", "⚔ 波西米亚铁匠之子", "系列本命", "SR", "《天国：拯救》系列累计游玩 ≥ 10 小时", ("franchise_hours", r"kingdom come|天国.*拯救", 10)),
    ("t_fr_gta", "🚗 洛圣都五星通缉犯", "系列本命", "SSR", "《GTA》系列累计游玩 ≥ 20 小时", ("franchise_hours", r"grand theft auto|\bgta\b", 20)),
    ("t_fr_rdr", "🤠 西部荒野神枪手", "系列本命", "SR", "《荒野大镖客》系列累计游玩 ≥ 10 小时", ("franchise_hours", r"red dead|荒野大镖客", 10)),
    ("t_fr_cp", "🦾 夜之城传奇雇佣兵", "系列本命", "SSR", "《赛博朋克 2077》累计游玩 ≥ 20 小时", ("franchise_hours", r"cyberpunk|赛博朋克", 20)),
    ("t_fr_tlou", "🔦 火萤末世幸存者", "系列本命", "SR", "《最后生还者》系列累计游玩 ≥ 10 小时", ("franchise_hours", r"last of us|最后生还者", 10)),
    ("t_fr_uncharted", "🧭 德雷克寻宝猎人", "系列本命", "SR", "《神秘海域》系列累计游玩 ≥ 5 小时", ("franchise_hours", r"uncharted|神秘海域", 5)),
    ("t_fr_tomb", "🏹 古墓考古探险家", "系列本命", "SR", "《古墓丽影》系列累计游玩 ≥ 10 小时", ("franchise_hours", r"tomb raider|古墓丽影", 10)),
    ("t_fr_ac_ubi", "🦅 兄弟会袖剑刺客", "系列本命", "SR", "《刺客信条》系列累计游玩 ≥ 20 小时", ("franchise_hours", r"assassin'?s creed|刺客信条", 20)),
    ("t_fr_yakuza", "🐉 神室町堂岛之龙", "系列本命", "SR", "《如龙》系列累计游玩 ≥ 15 小时", ("franchise_hours", r"yakuza|like a dragon|如龙|人中之龙|人中之龍|龍が如く", 15)),
    ("t_fr_horizon", "🏹 机械兽猎手埃洛伊", "系列本命", "SR", "《地平线》系列累计游玩 ≥ 10 小时", ("franchise_hours", r"horizon|地平线", 10)),
    ("t_fr_spider", "🕷 纽约友善好邻居", "系列本命", "SR", "《漫威蜘蛛侠》系列累计游玩 ≥ 5 小时", ("franchise_hours", r"spider-man|蜘蛛侠", 5)),
    ("t_fr_re", "☣ 浣熊市S.T.A.R.S.队员", "系列本命", "SSR", "《生化危机》系列累计游玩 ≥ 15 小时", ("franchise_hours", r"resident evil|biohazard|生化危机", 15)),
    ("t_fr_sh", "🌫 寂静岭表里行者", "系列本命", "SR", "拥有或游玩过《寂静岭》系列", ("franchise_games", r"silent hill|寂静岭", 1)),
    ("t_fr_fframe", "📷 射影机除灵少女", "系列本命", "R", "拥有《零 / Fatal Frame》系列", ("franchise_games", r"fatal frame|project zero|零～", 1)),
    ("t_fr_halo", "🪖 斯巴达战士117", "系列本命", "SR", "《光环》系列累计游玩 ≥ 15 小时", ("franchise_hours", r"\bhalo\b|光环", 15)),
    ("t_fr_gears", "⚙ 链锯枪战争机器", "系列本命", "SR", "《战争机器》系列累计游玩 ≥ 5 小时", ("franchise_hours", r"gears of war|gears 5|战争机器", 5)),
    ("t_fr_doom", "🔥 地狱毁灭战士", "系列本命", "R", "拥有或游玩过《DOOM》系列", ("franchise_games", r"\bdoom\b|毁灭战士", 1)),
    ("t_fr_cs", "🎯 反恐精英爆头大师", "系列本命", "SR", "《CS / Counter-Strike》累计游玩 ≥ 20 小时", ("franchise_hours", r"counter-strike|\bcs2\b|\bcsgo\b", 20)),
    ("t_fr_pubg", "🍗 绝地大吉大利今晚吃鸡", "系列本命", "SR", "《PUBG》累计游玩 ≥ 20 小时", ("franchise_hours", r"\bpubg\b|绝地求生", 20)),
    ("t_fr_lol", "🏆 召唤师峡谷老兵", "系列本命", "SR", "记录过《英雄联盟》游玩历程", ("franchise_games", r"league of legends|英雄联盟", 1)),
    ("t_fr_miku", "🎤 歌姬殿堂音游人", "系列本命", "SSR", "《初音未来》系列累计游玩 ≥ 20 小时", ("franchise_hours", r"初音|project diva|\bmiku\b", 20)),
    ("t_fr_genshin", "✨ 提瓦特大陆旅行者", "系列本命", "SR", "《原神》累计游玩 ≥ 20 小时", ("franchise_hours", r"genshin|原神", 20)),
    ("t_fr_itt", "💞 双人同行灵魂搭档", "系列本命", "R", "游玩过《双人成行 / 双影奇境》", ("franchise_games", r"it takes two|双人成行|split fiction|双影奇境", 1)),
    ("t_fr_castlevania", "🦇 恶魔城圣鞭传人", "系列本命", "R", "收录《恶魔城》系列 ≥ 2 款", ("franchise_games", r"castlevania|恶魔城", 2)),
    ("t_fr_megaman", "🤖 蓝色轰炸机洛克人", "系列本命", "R", "收录《洛克人 / Rockman》系列 ≥ 2 款", ("franchise_games", r"mega man|rockman|ロックマン|洛克人", 2)),
    ("t_fr_mslug", "💥 合金弹头重机枪手", "系列本命", "R", "收录《合金弹头 / Metal Slug》系列", ("franchise_games", r"metal slug|mslug|合金弹头", 1)),
    ("t_fr_fgc", "🥊 格斗搓招连段宗师", "系列本命", "SR", "收录街霸/拳皇/罪恶装备/月华剑士 ≥ 3 款", ("franchise_games", r"street fighter|king of fighters|guilty gear|月华剑士|月華の剣士|街霸|ストリートファイター|拳皇|铁拳|鉄拳", 3)),
    ("t_fr_okami", "🐺 天照大神笔神画师", "系列本命", "R", "收录《大神 Okami》", ("franchise_games", r"[oō]kami|大神", 1)),
    ("t_fr_ace", "✈ 皇牌空战苍穹王牌", "系列本命", "R", "游玩过《皇牌空战》系列", ("franchise_games", r"ace combat|皇牌空战", 1)),

    # --- 5. 游戏类型专精 (20) ---
    ("t_gn_act_50", "⚔ 动作冒险新锐", "类型专精", "R", "「动作冒险」类累计 ≥ 50 小时", ("genre_hours", "动作冒险", 50)),
    ("t_gn_act_500", "⚡ 动作之魂宗师", "类型专精", "SSR", "「动作冒险」类累计 ≥ 500 小时", ("genre_hours", "动作冒险", 500)),
    ("t_gn_rpg_50", "📖 角色扮演吟游诗人", "类型专精", "R", "「角色扮演」类累计 ≥ 50 小时", ("genre_hours", "角色扮演", 50)),
    ("t_gn_rpg_500", "📜 史诗RPG编年史官", "类型专精", "SSR", "「角色扮演」类累计 ≥ 500 小时", ("genre_hours", "角色扮演", 500)),
    ("t_gn_ow_50", "🧭 开放世界自由人", "类型专精", "R", "「开放世界」类累计 ≥ 50 小时", ("genre_hours", "开放世界", 50)),
    ("t_gn_ow_300", "🌍 地图全清探索狂魔", "类型专精", "SSR", "「开放世界」类累计 ≥ 300 小时", ("genre_hours", "开放世界", 300)),
    ("t_gn_fps_30", "🔫 战术射击神枪手", "类型专精", "R", "「刷宝射击」类累计 ≥ 30 小时", ("genre_hours", "刷宝射击", 30)),
    ("t_gn_fps_200", "🎯 枪林弹雨突击王", "类型专精", "SR", "「刷宝射击」类累计 ≥ 200 小时", ("genre_hours", "刷宝射击", 200)),
    ("t_gn_ind_30", "🎨 独立游戏品鉴者", "类型专精", "R", "「独立解谜」类累计 ≥ 30 小时", ("genre_hours", "独立解谜", 30)),
    ("t_gn_ind_200", "💡 独立神作发掘大师", "类型专精", "SR", "「独立解谜」类累计 ≥ 200 小时", ("genre_hours", "独立解谜", 200)),
    ("t_gn_slg_30", "♟ 运筹帷幄战术家", "类型专精", "R", "「策略战棋」类累计 ≥ 30 小时", ("genre_hours", "策略战棋", 30)),
    ("t_gn_slg_150", "🏛 再来一回合大统帅", "类型专精", "SR", "「策略战棋」类累计 ≥ 150 小时", ("genre_hours", "策略战棋", 150)),
    ("t_gn_fg_30", "🥋 格斗竞技武道家", "类型专精", "R", "「格斗竞技」类累计 ≥ 30 小时", ("genre_hours", "格斗竞技", 30)),
    ("t_gn_fg_150", "🏆 格斗之巅不败传说", "类型专精", "SR", "「格斗竞技」类累计 ≥ 150 小时", ("genre_hours", "格斗竞技", 150)),
    ("t_gn_sim_20", "🏡 慢生活模拟经营师", "类型专精", "R", "「模拟经营」类累计 ≥ 20 小时", ("genre_hours", "模拟经营", 20)),
    ("t_gn_sim_100", "🌻 田园牧歌大领主", "类型专精", "SR", "「模拟经营」类累计 ≥ 100 小时", ("genre_hours", "模拟经营", 100)),
    ("t_gn_rl_20", "🃏 肉鸽构筑牌佬", "类型专精", "R", "「肉鸽卡牌」类累计 ≥ 20 小时", ("genre_hours", "肉鸽卡牌", 20)),
    ("t_gn_race_10", "🏎 秋名山漂移车神", "类型专精", "R", "「竞速体育」类累计 ≥ 10 小时", ("genre_hours", "竞速体育", 10)),
    ("t_gn_moba_10", "⚔ 电竞峡谷节奏大师", "类型专精", "R", "「MOBA / 电竞」类累计 ≥ 10 小时", ("genre_hours", "MOBA / 电竞", 10)),
    ("t_gn_retro_10", "👾 掌机像素狂热者", "类型专精", "R", "「复古掌机」类累计 ≥ 10 小时", ("genre_hours", "复古掌机", 10)),

    # --- 6. 收藏、成就与创作 (24) ---
    ("t_ach_10", "🥉 成就初体验", "收藏与成就", "R", "全平台解锁成就 ≥ 10 项", ("ach_unlocked", 10)),
    ("t_ach_100", "🥈 百杯成就解锁者", "收藏与成就", "R", "全平台解锁成就 ≥ 100 项", ("ach_unlocked", 100)),
    ("t_ach_500", "🥇 五百奖杯搜集者", "收藏与成就", "SR", "全平台解锁成就 ≥ 500 项", ("ach_unlocked", 500)),
    ("t_ach_1000", "🏆 千座奖杯成就猎人", "收藏与成就", "SSR", "全平台解锁成就 ≥ 1,000 项", ("ach_unlocked", 1000)),
    ("t_ach_2000", "👑 两千成就黄金猎手", "收藏与成就", "SSR", "全平台解锁成就 ≥ 2,000 项", ("ach_unlocked", 2000)),
    ("t_ach_5000", "🌟 五千奖杯神圣殿堂", "收藏与成就", "UR", "全平台解锁成就 ≥ 5,000 项", ("ach_unlocked", 5000)),
    ("t_rare_10", "✨ 稀有奖杯捕手", "收藏与成就", "R", "解锁稀有成就 ≥ 10 项", ("rare_ach", 10)),
    ("t_rare_50", "💎 稀世珍宝收藏者", "收藏与成就", "SR", "解锁稀有成就 ≥ 50 项", ("rare_ach", 50)),
    ("t_rare_100", "🌠 百项稀有成就王者", "收藏与成就", "SSR", "解锁稀有成就 ≥ 100 项", ("rare_ach", 100)),
    ("t_comp_1", "🎬 初见通关字幕", "收藏与成就", "R", "标记通关 / 白金 ≥ 1 款游戏", ("completed", 1)),
    ("t_comp_10", "🏁 十部史诗见证者", "收藏与成就", "SR", "标记通关 / 白金 ≥ 10 款游戏", ("completed", 10)),
    ("t_comp_30", "📖 三十段冒险终结者", "收藏与成就", "SSR", "标记通关 / 白金 ≥ 30 款游戏", ("completed", 30)),
    ("t_perf_1", "💠 首次全成就白金", "收藏与成就", "SR", "达成全成就 / 白金 ≥ 1 款游戏", ("perfect", 1)),
    ("t_perf_5", "👑 五白金完美主义者", "收藏与成就", "SSR", "达成全成就 / 白金 ≥ 5 款游戏", ("perfect", 5)),
    ("t_col_100", "📚 百游藏书阁", "收藏与成就", "R", "游戏库总收录 ≥ 100 款", ("total_games", 100)),
    ("t_col_500", "🏛 五百部电子博物馆", "收藏与成就", "SR", "游戏库总收录 ≥ 500 款", ("total_games", 500)),
    ("t_col_1000", "🏰 千游大收藏家", "收藏与成就", "SSR", "游戏库总收录 ≥ 1,000 款", ("total_games", 1000)),
    ("t_col_1500", "🌌 一千五百世界守护者", "收藏与成就", "UR", "游戏库总收录 ≥ 1,500 款", ("total_games", 1500)),
    ("t_rev_1", "✍ 深度游戏鉴赏家", "收藏与成就", "SR", "撰写 AI 深度评测 ≥ 1 篇", ("reviews", 1)),
    ("t_rev_5", "📰 专栏评测主笔", "收藏与成就", "SSR", "撰写 AI 深度评测 ≥ 5 篇", ("reviews", 5)),
    ("t_shot_100", "📷 游戏摄影爱好者", "收藏与成就", "R", "记录游戏画面 ≥ 100 帧", ("screenshots", 100)),
    ("t_shot_1000", "🎞 千帧时光胶片师", "收藏与成就", "SR", "记录游戏画面 ≥ 1,000 帧", ("screenshots", 1000)),
    ("t_shot_3000", "🎥 三千帧首席摄影官", "收藏与成就", "SSR", "记录游戏画面 ≥ 3,000 帧", ("screenshots", 3000)),
    ("t_vid_5", "🎬 游戏实况剪辑师", "收藏与成就", "SR", "解析或归档游戏录像 ≥ 5 段", ("videos", 5)),

    # --- 7. 互动与奇趣彩蛋 (16) ---
    ("t_fun_sess50", "🗓 五十次冒险出征", "互动彩蛋", "R", "累计游玩历程会话 ≥ 50 次", ("sessions", 50)),
    ("t_fun_sess300", "📓 三百页冒险日记", "互动彩蛋", "SR", "累计游玩历程会话 ≥ 300 次", ("sessions", 300)),
    ("t_fun_26_50", "🎇 2026年度热情玩家", "互动彩蛋", "R", "2026 年累计游玩 ≥ 50 小时", ("year_2026_hours", 50)),
    ("t_fun_26_200", "🔥 2026年度核心肝帝", "互动彩蛋", "SSR", "2026 年累计游玩 ≥ 200 小时", ("year_2026_hours", 200)),
    ("t_fun_26_g50", "🌠 2026百花齐放玩家", "互动彩蛋", "SR", "2026 年游玩过 ≥ 50 款游戏", ("year_2026_games", 50)),
    ("t_fun_night", "🌙 凌晨三点修仙党", "互动彩蛋", "SR", "在凌晨 0:00–5:00 留下过游玩记录", ("late_night", 1)),
    ("t_fun_streak7", "🔥 七日连战不断电", "互动彩蛋", "SR", "单年最长连续活跃 ≥ 7 天", ("streak_days", 7)),
    ("t_fun_streak14", "⚡ 半月连肝铁人", "互动彩蛋", "SSR", "单年最长连续活跃 ≥ 14 天", ("streak_days", 14)),
    ("t_fun_gacha1", "🎰 命运扭蛋初体验", "互动彩蛋", "R", "使用过「今日命运扭蛋机」", ("interaction", "gacha_pulls", 1)),
    ("t_fun_gacha10", "🌟 扭蛋机十连欧皇", "互动彩蛋", "SR", "累计拉动命运扭蛋机 ≥ 10 次", ("interaction", "gacha_pulls", 10)),
    ("t_fun_hof9", "🖼 九宫格神作策展人", "互动彩蛋", "SSR", "填满「人生必玩 3×3 生涯九宫格」全部 9 格", ("hof_filled", 9)),
    ("t_fun_export", "📸 社交名片设计师", "互动彩蛋", "R", "导出过冒险者公会卡、3×3 分享图或回顾海报", ("interaction", "exports", 1)),
    ("t_fun_mascot", "✨ 互动彩蛋收藏家", "互动彩蛋", "R", "累计体验扭蛋、主题换装、名片导出等站内互动 ≥ 5 次", ("interaction_sum", ("rinne_talks", "gacha_pulls", "theme_switches", "exports", "arcade_plays", "mascot_pokes"), 5)),
    ("t_fun_theme", "🎨 二次元换装达人", "互动彩蛋", "R", "自定义或切换过主题皮肤", ("interaction", "theme_switches", 1)),
    ("t_fun_aititle", "✨ AI冠名天选之人", "互动彩蛋", "SR", "通过 AI 专属称号生成器生成过称号", ("interaction", "ai_title_gens", 1)),
    ("t_fun_hl10", "⭐ 高光时刻定格者", "互动彩蛋", "R", "标记精选高光截图 ≥ 10 张", ("highlights", 10)),
]

assert len(_RAW_BUILTIN_TITLES) == 200, f"Expected 200 built-in titles, got {len(_RAW_BUILTIN_TITLES)}"
BUILTIN_TITLES: list[dict[str, Any]] = [
    {"id": tid, "label": lbl, "category": cat, "rarity": rar, "tip": tip, "rule": rule}
    for tid, lbl, cat, rar, tip, rule in _RAW_BUILTIN_TITLES
]
BUILTIN_TITLE_CORES: set[str] = {normalize_title_core(t["label"]) for t in BUILTIN_TITLES}
assert len(BUILTIN_TITLE_CORES) == 200, "Built-in titles contain duplicate normalized names!"


# =========================================================================
# 75 PERSISTENT GAMECHRONICLE SOFTWARE ACHIEVEMENTS
# Each item: (id, icon, name, desc, category, rarity, exp_reward, rule)
# =========================================================================
_RAW_ACHIEVEMENTS: list[tuple[str, str, str, str, str, str, int, tuple[Any, ...]]] = [
    # 时光行者 (7)
    ("ach_h10", "🌱", "初入异界", "全平台累计游玩达到 10 小时", "时光行者", "R", 60, ("total_hours", 10)),
    ("ach_h100", "⭐", "百时旅人", "全平台累计游玩达到 100 小时", "时光行者", "R", 120, ("total_hours", 100)),
    ("ach_h500", "🔥", "五百时老兵", "全平台累计游玩达到 500 小时", "时光行者", "SR", 200, ("total_hours", 500)),
    ("ach_h1000", "⚔", "千时传奇", "全平台累计游玩突破 1,000 小时", "时光行者", "SR", 350, ("total_hours", 1000)),
    ("ach_h3000", "👑", "三千世界行者", "全平台累计游玩突破 3,000 小时", "时光行者", "SSR", 600, ("total_hours", 3000)),
    ("ach_h5000", "🌌", "五千时殿堂", "全平台累计游玩突破 5,000 小时", "时光行者", "UR", 1000, ("total_hours", 5000)),
    ("ach_one100", "💎", "倾心百时", "任意单款游戏投入达到 100 小时", "时光行者", "SSR", 300, ("max_single_hours", 100)),
    # 全平台制霸 (8)
    ("ach_p2", "🔀", "双栖玩家", "在至少 2 个不同平台留下游玩足迹", "全平台制霸", "R", 60, ("active_plats", 2)),
    ("ach_p5", "🌐", "全平台通吃", "在至少 5 个不同平台留下游玩足迹", "全平台制霸", "SR", 180, ("active_plats", 5)),
    ("ach_p8", "🚀", "次元大满贯", "横跨至少 8 个游戏平台", "全平台制霸", "SSR", 400, ("active_plats", 8)),
    ("ach_p10", "👑", "全世代主机制霸", "横跨至少 10 个游戏平台", "全平台制霸", "UR", 700, ("active_plats", 10)),
    ("ach_emu10", "🕹", "复古考古入门", "模拟器游戏库收录达到 10 款", "全平台制霸", "R", 80, ("emu_games", 10)),
    ("ach_emu100", "👾", "复古博物馆长", "模拟器游戏库收录达到 100 款", "全平台制霸", "SR", 240, ("emu_games", 100)),
    ("ach_emu300", "🏛", "三百卡带藏家", "模拟器游戏库收录达到 300 款", "全平台制霸", "SSR", 450, ("emu_games", 300)),
    ("ach_5eras", "🕰", "跨世纪旅人", "同时收录 1980s 到 2020s 全部五个年代的游戏", "全平台制霸", "UR", 600, ("all_5_eras", 1)),
    # 收藏与通关 (9)
    ("ach_g100", "📚", "百游书架", "游戏库总收录达到 100 款", "收藏与通关", "R", 80, ("total_games", 100)),
    ("ach_g500", "🏛", "五百典藏", "游戏库总收录达到 500 款", "收藏与通关", "SR", 220, ("total_games", 500)),
    ("ach_g1000", "🏰", "千游宝库", "游戏库总收录突破 1,000 款", "收藏与通关", "SSR", 450, ("total_games", 1000)),
    ("ach_c1", "🎬", "初尝通关", "在库内标记通关第 1 款游戏", "收藏与通关", "R", 100, ("completed", 1)),
    ("ach_c10", "🏁", "故事终结者", "累计标记通关达到 10 款游戏", "收藏与通关", "SR", 300, ("completed", 10)),
    ("ach_pf1", "💠", "完美主义者", "达成第 1 款全成就 / 白金游戏", "收藏与通关", "SR", 250, ("perfect", 1)),
    ("ach_pf5", "👑", "白金猎手", "累计达成 5 款全成就 / 白金游戏", "收藏与通关", "SSR", 600, ("perfect", 5)),
    ("ach_a500", "🏆", "奖杯收割机", "全平台解锁成就累计达到 500 项", "收藏与通关", "SR", 220, ("ach_unlocked", 500)),
    ("ach_a2000", "🌟", "两千杯耀世", "全平台解锁成就累计突破 2,000 项", "收藏与通关", "SSR", 500, ("ach_unlocked", 2000)),
    # 影像与创作 (7)
    ("ach_hl1", "⭐", "第一缕高光", "标记第 1 张精选高光游戏画面", "影像与创作", "R", 80, ("highlights", 1)),
    ("ach_sh100", "📷", "影像档案员", "累计记录游戏画面达到 100 帧", "影像与创作", "R", 100, ("screenshots", 100)),
    ("ach_sh1000", "🎞", "千帧记忆库", "累计记录游戏画面突破 1,000 帧", "影像与创作", "SR", 260, ("screenshots", 1000)),
    ("ach_vid1", "🎬", "胶片导演", "归档或解析第 1 段游戏录像", "影像与创作", "R", 120, ("videos", 1)),
    ("ach_rev1", "✍", "初试笔锋", "使用 AI 生成第 1 篇深度游戏评测", "影像与创作", "SR", 180, ("reviews", 1)),
    ("ach_rev5", "📰", "专栏评论家", "累计撰写 5 篇深度游戏评测", "影像与创作", "SSR", 450, ("reviews", 5)),
    ("ach_sess100", "📓", "百场历程记录", "累计记录 100 次游玩会话历程", "影像与创作", "SR", 200, ("sessions", 100)),
    # 二次元互动 (11)
    ("ach_gacha1", "🎰", "初次扭蛋", "第一次拉动「今日命运扭蛋机」", "二次元互动", "R", 80, ("interaction", "gacha_pulls", 1)),
    ("ach_gacha_ssr", "🌈", "欧皇降临！", "在命运扭蛋机中抽出 UR / SSR 命运之作", "二次元互动", "SR", 180, ("interaction", "gacha_ssr", 1)),
    ("ach_gacha10", "🎲", "十连老手", "累计使用命运扭蛋机达到 10 次", "二次元互动", "SR", 220, ("interaction", "gacha_pulls", 10)),
    ("ach_hof9", "🖼", "九宫格策展人", "填满「人生必玩 3×3 生涯九宫格」全部 9 个格位", "二次元互动", "SSR", 300, ("hof_filled", 9)),
    ("ach_export1", "📸", "名片印制师", "首次导出冒险者公会卡、3×3 分享图或回顾海报 PNG", "二次元互动", "R", 100, ("interaction", "exports", 1)),
    ("ach_mascot5", "✨", "气氛组常客", "累计体验扭蛋、主题换装、名片导出等站内互动达到 5 次", "二次元互动", "R", 90, ("interaction_sum", ("rinne_talks", "gacha_pulls", "theme_switches", "exports", "arcade_plays", "mascot_pokes"), 5)),
    ("ach_aititle1", "✨", "专属冠名", "使用 AI 专属称号生成器定制个人称号", "二次元互动", "SR", 180, ("interaction", "ai_title_gens", 1)),
    ("ach_theme1", "🎨", "百变外观", "切换或自定义过二次元主题皮肤", "二次元互动", "R", 80, ("interaction", "theme_switches", 1)),
    ("ach_night", "🌙", "深夜修仙党", "在凌晨 0:00–5:00 留下过游玩记录", "二次元互动", "SR", 150, ("late_night", 1)),
    ("ach_streak7", "⚡", "七日连肝", "单年内连续 7 天保持游玩活跃", "二次元互动", "SSR", 320, ("streak_days", 7)),
    ("ach_aimerge", "🤖", "秩序整理师", "使用过 AI 多平台合并分析、多平台合并或防误合并规则", "二次元互动", "R", 120, ("ai_merge_used", 1)),
    # 秘密街机厅 (20 — 含最高难度 & 丰富音游挑战!)
    ("ach_secret_arcade", "🕹", "里世界访客", "通过隐藏彩蛋发现并进入「秘密街机厅」", "秘密街机厅", "SR", 200, ("interaction", "arcade_plays", 1)),
    ("ach_arcade_master", "🏅", "街机厅高分王", "在秘密街机厅任意小游戏中单局得分达到 1,000 分", "秘密街机厅", "SSR", 350, ("interaction", "arcade_best_score", 1000)),
    ("ach_quiz_god", "🧠", "游戏库活字典", "在「封面 / 时长猜想」达成 5 连胜", "秘密街机厅", "SR", 260, ("interaction", "quiz_best_streak", 5)),
    ("ach_quiz_legend", "🔮", "全知游戏百科", "在「封面 / 时长猜想」达成 10 连胜", "秘密街机厅", "UR", 550, ("interaction", "quiz_best_streak", 10)),
    ("ach_snake_500", "🐍", "贪吃蛇新星", "在「热力图贪吃蛇」单局得分达到 500 分", "秘密街机厅", "R", 120, ("interaction", "snake_best_score", 500)),
    ("ach_snake_1500", "🏆", "白金吞噬者", "在「热力图贪吃蛇」单局得分突破 1,500 分", "秘密街机厅", "SR", 280, ("interaction", "snake_best_score", 1500)),
    ("ach_snake_len28", "🐉", "满屏蛇王", "在「热力图贪吃蛇」单局蛇身长度达到 28 格", "秘密街机厅", "SSR", 420, ("interaction", "snake_best_len", 28)),
    ("ach_br_clear1", "🧱", "碎砖揭幕", "在「封面打砖块」击碎全部砖块揭晓 1 张封面", "秘密街机厅", "R", 140, ("interaction", "breakout_clears", 1)),
    ("ach_br_max_clear", "⚡", "极速反射神经", "在「封面打砖块」最高难度（球速 ≥ 2.8x 极速）下通关 1 面封面", "秘密街机厅", "SSR", 450, ("interaction", "breakout_max_clears", 1)),
    ("ach_br_max_flawless", "👑", "光速零失误神手", "在「封面打砖块」最高难度（球速 ≥ 3.0x）且全程不掉命通关", "秘密街机厅", "UR", 750, ("interaction", "breakout_max_flawless", 1)),
    ("ach_rh_clear1", "🎵", "初登音游舞台", "在「音游节拍抓拍手」完整演奏通关任意 1 首曲目", "秘密街机厅", "R", 100, ("interaction", "rhythm_clears", 1)),
    ("ach_rh_vocal1", "🎹", "纯器乐演奏者", "使用纯器乐模式（内置合成器 / 免费 MIDI / 本地 MIDI / 曲库）完整演奏通关 1 首曲目", "秘密街机厅", "R", 130, ("interaction", "rhythm_vocal_clears", 1)),
    ("ach_rh_full1", "🎼", "全曲制霸演奏家", "完整演奏通关 1 首免费完整 MIDI 库或本地完整音频/MIDI 曲目", "秘密街机厅", "SR", 260, ("interaction", "rhythm_full_clears", 1)),
    ("ach_rh_combo100", "⚡", "百连音符狂想", "在音游单局达成 100+ MAX COMBO", "秘密街机厅", "SR", 260, ("interaction", "rhythm_best_combo", 100)),
    ("ach_rh_producers3", "🎻", "百变乐器大师", "累计使用 ≥ 3 种不同乐器音色（原曲多乐器/钢琴/摇滚吉他/箱琴/合成器/小提琴/八音盒/长笛/8-Bit）完成音游演奏", "秘密街机厅", "SR", 280, ("interaction", "rhythm_producers_count", 3)),
    ("ach_rh_fc", "🌈", "精密全连 FULL COMBO", "音游单局 0 MISS 全连通关（谱面 ≥ 40 音符）", "秘密街机厅", "SSR", 420, ("interaction", "rhythm_fc_clears", 1)),
    ("ach_rh_hard_clear", "🔥", "困难谱面征服者", "在最高难度（🔥 困难）下完整通关音游且准确率 ≥ 85%", "秘密街机厅", "SR", 320, ("interaction", "rhythm_hard_clears", 1)),
    ("ach_rh_hard_s", "👑", "困难 S 级演奏大师", "在最高难度（🔥 困难）下达成 S 或 SS 评级（≥ 95% 且 0 MISS）", "秘密街机厅", "SSR", 520, ("interaction", "rhythm_hard_s", 1)),
    ("ach_rh_hard_hispeed", "🚀", "极速读谱神手", "在最高难度（🔥 困难）且流速 ≥ 1.8x 下通关（准确率 ≥ 80%）", "秘密街机厅", "SSR", 540, ("interaction", "rhythm_hard_hispeed", 1)),
    ("ach_rh_hard_ss", "💎", "绝对音感 SS 传奇", "在最高难度（🔥 困难）下达成 SS 评级（≥ 99% 且 0 MISS）", "秘密街机厅", "UR", 900, ("interaction", "rhythm_hard_ss", 1)),
    # 凛音雪窗 · 专属互动成就 (10)
    ("ach_rinne_window", "❄️", "推开雪窗之人", "通过霜月试炼，在风雪之后推开了藏着凛音的秘密雪窗", "凛音雪窗", "UR", 1200, ("interaction", "rinne_unlocked", 1)),
    ("ach_rinne_hello", "💬", "雪窗初语", "首次与凛音进行互动并倾听她的回应", "凛音雪窗", "R", 80, ("interaction", "rinne_talks", 1)),
    ("ach_rinne_headpat", "🤍", "摸头杀专家", "按住左键轻抚凛音的头顶累计达到 5 次", "凛音雪窗", "R", 120, ("interaction", "rinne_headpats", 5)),
    ("ach_rinne_hair", "✨", "银发造型师", "轻抚凛音的刘海或拨动侧麻花辫累计达到 5 次", "凛音雪窗", "R", 120, ("interaction", "rinne_hair_touches", 5)),
    ("ach_rinne_clasp", "🌙", "霜月微光", "轻触并点亮凛音领口的银色月牙胸针累计 3 次", "凛音雪窗", "SR", 160, ("interaction", "rinne_clasp_touches", 3)),
    ("ach_rinne_shy", "🌸", "耳尖泛红", "触碰凛音的脸颊、耳朵或斗篷引发害羞反应累计 5 次", "凛音雪窗", "SR", 180, ("interaction", "rinne_shy_touches", 5)),
    ("ach_rinne_bilingual", "🎙", "双语雪夜", "在雪窗下分别听过凛音的中文与日语语音陪伴", "凛音雪窗", "SR", 200, ("interaction", "rinne_langs_count", 2)),
    ("ach_rinne_zones", "💫", "心有灵犀", "探索触发凛音身上至少 7 种不同部位的专属互动", "凛音雪窗", "SSR", 360, ("interaction", "rinne_zones_count", 7)),
    ("ach_rinne_bond50", "💎", "冬窗知己", "与凛音累计互动达到 50 次", "凛音雪窗", "SSR", 420, ("interaction", "rinne_talks", 50)),
    ("ach_rinne_all_zones", "👑", "霜月全默契", "探索触发凛音全部 10 处部位的专属互动（头顶/刘海/麻花辫/脸颊/耳朵/眼睛/嘴角/胸针/手部/斗篷）", "凛音雪窗", "UR", 680, ("interaction", "rinne_zones_count", 10)),
    # vNext 轻通关与留念成就 (3)
    ("ach_weekly_flag1", "❄️", "雪窗之约", "认领并完成第 1 次「周末轻通关 · 本周 Flag」并盖上凛音雪花印章", "二次元互动", "SR", 150, ("interaction", "weekly_flags_done", 1)),
    ("ach_weekly_flag5", "🎯", "反电子阳痿斗士", "累计完成 5 次「本周 Flag」轻通关计划，彻底击退吃灰焦虑", "二次元互动", "SSR", 360, ("interaction", "weekly_flags_done", 5)),
    ("ach_ticket_card", "🎟️", "光影留念票根", "使用「通关纪念票根 / 胶片明信片」导出 1 张专属纪念分享卡", "二次元互动", "R", 100, ("interaction", "ticket_exports", 1)),
]

assert len(_RAW_ACHIEVEMENTS) == 75
BUILTIN_ACHIEVEMENTS: list[dict[str, Any]] = [
    {"id": aid, "icon": ico, "name": nm, "desc": desc, "category": cat, "rarity": rar, "exp": exp, "rule": rule}
    for aid, ico, nm, desc, cat, rar, exp, rule in _RAW_ACHIEVEMENTS
]

_FRANCHISE_RX: dict[str, re.Pattern[str]] = {
    item["rule"][1]: re.compile(item["rule"][1], re.I)
    for item in (*BUILTIN_TITLES, *BUILTIN_ACHIEVEMENTS)
    if item["rule"][0] in ("franchise_hours", "franchise_games")
}


def _infer_era_decade(g: dict[str, Any]) -> int:
    yr = int(g.get("release_year") or 0)
    if 1975 <= yr <= 2035:
        return (yr // 10) * 10
    sub = str(g.get("sub_platform") or "").upper()
    if sub in ("FC", "NES", "ATARI / 其它"):
        return 1980
    if sub in ("SFC", "SNES", "MD", "PS1", "N64", "SS", "GB", "GBC", "GB / GBC", "PCE", "街机 ARCADE"):
        return 1990
    if sub in ("PS2", "DC", "NGC", "GBA", "NDS", "PSP", "WII", "XBOX / 360"):
        return 2000
    if sub in ("3DS", "WII U", "PSV", "PS3", "PS4", "XBOX ONE", "XBOX 360"):
        return 2010
    if sub in ("PS5", "XSX", "NS2", "SWITCH", "SWITCH 模拟", "PC XGP"):
        return 2020
    if g.get("platform") == "Switch / NS2":
        return 2020
    return 0


def _collect_metrics() -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Compute real live library & interactive metrics for evaluating all 200 titles and 75 achievements."""
    settings = db.get_all_settings()
    hide_demos = bool(settings.get("hide_demo_games", True))
    all_games = db.list_games(slim=True)
    vis_games = [g for g in all_games if not (hide_demos and is_demo_or_trial_game(str(g.get("name") or "")))]

    total_sec = 0
    max_single_sec = 0
    plat_sec: dict[str, int] = defaultdict(int)
    plat_games: dict[str, int] = defaultdict(int)
    sub_sec: dict[str, int] = defaultdict(int)
    sub_games: dict[str, int] = defaultdict(int)
    emu_sub_set: set[str] = set()
    genre_sec: dict[str, int] = defaultdict(int)
    era_games: dict[int, int] = defaultdict(int)
    emu_games = 0
    multi_plat_games = 0
    completed = 0
    perfect = 0
    ach_unlocked = 0
    rare_ach = 0
    reviews = 0
    screenshots = 0
    highlights = 0
    sessions_cnt = 0
    game_name_secs: list[tuple[str, int]] = []

    for g in vis_games:
        sec = int(g.get("total_seconds") or 0)
        game_name_secs.append((str(g.get("name") or ""), sec))
        total_sec += sec
        if sec > max_single_sec:
            max_single_sec = sec
        if g.get("status") == "completed":
            completed += 1
        elif g.get("status") == "perfect":
            completed += 1
            perfect += 1
        ach_unlocked += int(g.get("achievements_unlocked") or 0)
        rare_ach += int(g.get("rare_achievements") or 0)
        reviews += int(g.get("review_count") or 0)
        screenshots += int(g.get("screenshot_count") or 0)
        highlights += int(g.get("highlight_count") or 0)
        sessions_cnt += int(g.get("session_count") or 0)

        p = str(g.get("platform") or "Windows")
        sub = str(g.get("sub_platform") or "")
        bd = g.get("platform_breakdown") or [{"platform": p, "sub_platform": sub, "seconds": sec}]
        has_emu = (p in ("模拟器", "掌机实机")) or any(
            str(b.get("platform") or "") in ("模拟器", "掌机实机") for b in bd
        )
        if has_emu:
            emu_games += 1
        if p in ("模拟器", "掌机实机") and sub:
            emu_sub_set.add(sub)

        seen_p: set[str] = set()
        seen_s: set[str] = set()
        seen_slots: set[tuple[str, str]] = set()
        for b in bd:
            bp = str(b.get("platform") or p)
            bs = str(b.get("sub_platform") or "")
            bsec = int(b.get("seconds") or 0)
            seen_slots.add((bp, bs))
            plat_sec[bp] += bsec
            if bp not in seen_p:
                seen_p.add(bp)
                plat_games[bp] += 1
            if bs:
                sub_sec[bs] += bsec
                if bs not in seen_s:
                    seen_s.add(bs)
                    sub_games[bs] += 1
                if bp in ("模拟器", "掌机实机"):
                    emu_sub_set.add(bs)
        if len(seen_slots) >= 2 or (str(g.get("playtime_source") or "") == "多平台合计" and int(g.get("edition_count") or 0) >= 2):
            multi_plat_games += 1

        for gn in (g.get("genres") or []):
            genre_sec[str(gn)] += sec

        dec = _infer_era_decade(g)
        if dec:
            era_games[dec] += 1

    valid_ids = {int(g["id"]) for g in vis_games}

    # Sessions / videos / late-night / streak stats (honoring hide_demo_games consistently)
    with db.get_db() as conn:
        vid_rows = conn.execute("SELECT game_id FROM sessions WHERE video_path != '' OR (videos_json != '' AND videos_json != '[]')").fetchall()
        late_rows = conn.execute("SELECT game_id FROM sessions WHERE CAST(substr(started_at, 12, 2) AS INTEGER) BETWEEN 0 AND 4").fetchall()
        day_rows = conn.execute("SELECT DISTINCT game_id, substr(started_at, 1, 10) AS d FROM sessions WHERE duration_seconds > 0 ORDER BY d ASC").fetchall()
        pdp_days = conn.execute("SELECT DISTINCT game_id, play_date AS d FROM platform_daily_plays WHERE seconds > 0 ORDER BY d ASC").fetchall()
        s26_rows = conn.execute(
            "SELECT game_id, substr(started_at, 1, 10) AS d, COALESCE(SUM(duration_seconds), 0) AS sec FROM sessions WHERE started_at >= '2026-01-01 00:00:00' AND started_at <= '2026-12-31 23:59:59' GROUP BY game_id, d"
        ).fetchall()
        p26_rows = conn.execute(
            "SELECT game_id, play_date AS d, COALESCE(SUM(seconds), 0) AS sec FROM platform_daily_plays WHERE play_date >= '2026-01-01' AND play_date <= '2026-12-31' GROUP BY game_id, play_date"
        ).fetchall()

    vid_cnt = sum(1 for r in vid_rows if int(r["game_id"]) in valid_ids)
    late_cnt = sum(1 for r in late_rows if int(r["game_id"]) in valid_ids)
    all_days = sorted(
        {r["d"] for r in day_rows if int(r["game_id"]) in valid_ids and r["d"] and len(r["d"]) == 10}
        | {r["d"] for r in pdp_days if int(r["game_id"]) in valid_ids and r["d"] and len(r["d"]) == 10}
    )
    max_streak = 0
    cur_streak = 0
    prev_d: date | None = None
    for ds in all_days:
        try:
            cur_d = date.fromisoformat(ds)
        except Exception:
            continue
        if prev_d and (cur_d - prev_d).days == 1:
            cur_streak += 1
        else:
            cur_streak = 1
        if cur_streak > max_streak:
            max_streak = cur_streak
        prev_d = cur_d

    # 2026 exact metrics (deduplicating sessions + platform_daily_plays per (game_id, day) without pre-2026 bleed)
    y26_by_game: dict[int, int] = defaultdict(int)
    y26_local_gd: dict[tuple[int, str], int] = defaultdict(int)
    for r in s26_rows:
        gid = int(r["game_id"])
        if gid not in valid_ids:
            continue
        sec = int(r["sec"] or 0)
        y26_by_game[gid] += sec
        y26_local_gd[(gid, str(r["d"] or ""))] += sec
    for r in p26_rows:
        gid = int(r["game_id"])
        if gid not in valid_ids:
            continue
        extra = max(0, int(r["sec"] or 0) - y26_local_gd.get((gid, str(r["d"] or "")), 0))
        if extra > 0:
            y26_by_game[gid] += extra

    y26_games_set: set[int] = {gid for gid, sec in y26_by_game.items() if sec >= 60}
    for g in vis_games:
        gid = int(g["id"])
        lp = str(g.get("last_played_at") or "")
        fp = str(g.get("platform_first_played") or "")
        tot_g = int(g.get("total_seconds") or 0)
        if lp.startswith("2026-") and tot_g >= 60:
            y26_games_set.add(gid)
            if fp.startswith("2026-") or int(g.get("release_year") or 0) >= 2026:
                y26_by_game[gid] = max(y26_by_game[gid], tot_g)
    y26_games = len(y26_games_set)
    y26_sec = sum(y26_by_game.values())

    hof = settings.get("hall_of_fame_ids") or []
    hof_seen: set[int] = set()
    for x in (hof if isinstance(hof, list) else []):
        if x is None or isinstance(x, bool):
            continue
        try:
            xid = int(x)
            if xid in valid_ids:
                hof_seen.add(xid)
        except (TypeError, ValueError):
            continue
    hof_filled = len(hof_seen)
    inter = settings.get("gc_interaction_stats") or {}
    if not isinstance(inter, dict):
        inter = {}
    excl_cnt = len(settings.get("ai_merge_exclusions") or []) if isinstance(settings.get("ai_merge_exclusions"), list) else 0
    has_ai_merge_cache = 1 if (DATA_DIR / "ai_merge_cache.json").exists() else 0
    ai_merge_used = excl_cnt + multi_plat_games + has_ai_merge_cache + int(inter.get("ai_merge_runs") or 0)

    metrics = {
        "total_hours": total_sec / 3600.0,
        "max_single_hours": max_single_sec / 3600.0,
        "plat_hours": {k: v / 3600.0 for k, v in plat_sec.items()},
        "plat_games": dict(plat_games),
        "active_plats": sum(1 for k, v in plat_sec.items() if v > 0) or len(plat_games),
        "sub_hours": {k: v / 3600.0 for k, v in sub_sec.items()},
        "sub_games": dict(sub_games),
        "emu_games": emu_games,
        "emu_subs": len(emu_sub_set),
        "genre_hours": {k: v / 3600.0 for k, v in genre_sec.items()},
        "era_games": dict(era_games),
        "all_5_eras": 1 if all(era_games.get(d, 0) > 0 for d in (1980, 1990, 2000, 2010, 2020)) else 0,
        "ach_unlocked": ach_unlocked,
        "rare_ach": rare_ach,
        "completed": completed,
        "perfect": perfect,
        "total_games": len(vis_games),
        "reviews": reviews,
        "screenshots": screenshots,
        "highlights": highlights,
        "videos": vid_cnt,
        "sessions": sessions_cnt,
        "year_2026_hours": y26_sec / 3600.0,
        "year_2026_games": y26_games,
        "late_night": late_cnt,
        "streak_days": max_streak,
        "hof_filled": hof_filled,
        "interactions": inter,
        "ai_exclusions": excl_cnt,
        "multi_plat_games": multi_plat_games,
        "ai_merge_used": ai_merge_used,
        "vis_games": vis_games,
        "game_name_secs": game_name_secs,
    }
    return metrics, vis_games


def _eval_rule(rule: tuple[Any, ...], m: dict[str, Any]) -> tuple[bool, float, float]:
    """Return (unlocked, current_val, target_val)."""
    kind = rule[0]
    if kind == "always":
        return True, 1, 1
    if kind in ("total_hours", "max_single_hours", "active_plats", "emu_games", "emu_subs", "all_5_eras",
                "ach_unlocked", "rare_ach", "completed", "perfect", "total_games", "reviews",
                "screenshots", "highlights", "videos", "sessions", "year_2026_hours", "year_2026_games",
                "late_night", "streak_days", "hof_filled", "ai_exclusions", "multi_plat_games", "ai_merge_used"):
        cur = float(m.get(kind, 0) or 0)
        tgt = float(rule[1])
        return cur >= tgt, cur, tgt
    if kind == "plat_hours":
        cur = float(m["plat_hours"].get(rule[1], 0.0))
        tgt = float(rule[2])
        return cur >= tgt, cur, tgt
    if kind == "plat_games":
        cur = float(m["plat_games"].get(rule[1], 0))
        tgt = float(rule[2])
        return cur >= tgt, cur, tgt
    if kind == "sub_games":
        cur = float(m["sub_games"].get(rule[1], 0))
        tgt = float(rule[2])
        return cur >= tgt, cur, tgt
    if kind == "sub_hours":
        cur = float(m["sub_hours"].get(rule[1], 0.0))
        tgt = float(rule[2])
        return cur >= tgt, cur, tgt
    if kind == "era_games":
        cur = float(m["era_games"].get(int(rule[1]), 0))
        tgt = float(rule[2])
        return cur >= tgt, cur, tgt
    if kind == "genre_hours":
        cur = float(m["genre_hours"].get(rule[1], 0.0))
        tgt = float(rule[2])
        return cur >= tgt, cur, tgt
    if kind == "franchise_hours":
        rx = _FRANCHISE_RX.get(rule[1]) or re.compile(rule[1], re.I)
        cur = sum(sec for nm, sec in m["game_name_secs"] if rx.search(nm)) / 3600.0
        tgt = float(rule[2])
        return cur >= tgt, cur, tgt
    if kind == "franchise_games":
        rx = _FRANCHISE_RX.get(rule[1]) or re.compile(rule[1], re.I)
        cur = float(sum(1 for nm, _ in m["game_name_secs"] if rx.search(nm)))
        tgt = float(rule[2])
        return cur >= tgt, cur, tgt
    if kind == "interaction":
        cur = float((m["interactions"] or {}).get(rule[1], 0) or 0)
        tgt = float(rule[2])
        return cur >= tgt, cur, tgt
    if kind == "interaction_sum":
        inter_map = m["interactions"] or {}
        cur = float(sum(float(inter_map.get(k, 0) or 0) for k in rule[1]))
        tgt = float(rule[2])
        return cur >= tgt, cur, tgt
    return False, 0, 1


def evaluate_guild_state(silent_init: bool = False) -> dict[str, Any]:
    """Evaluate all 200 built-in titles, AI/custom titles, and 75 persistent software achievements."""
    with _GUILD_LOCK:
        return _evaluate_guild_state_locked(silent_init=silent_init)


def _evaluate_guild_state_locked(silent_init: bool = False) -> dict[str, Any]:
    settings = db.get_all_settings()
    metrics, _ = _collect_metrics()

    # 1. Evaluate 200 built-in titles
    titles_out: list[dict[str, Any]] = []
    unlocked_builtin_count = 0
    for t in BUILTIN_TITLES:
        ok, cur, tgt = _eval_rule(t["rule"], metrics)
        if ok:
            unlocked_builtin_count += 1
        titles_out.append(
            {
                "id": t["id"],
                "label": t["label"],
                "category": t["category"],
                "rarity": t["rarity"],
                "tip": t["tip"],
                "unlocked": ok,
                "current": round(cur, 1),
                "target": tgt,
                "source": "builtin",
            }
        )

    # 2. Evaluate 75 persistent software achievements
    saved_ach = settings.get("gc_unlocked_achievements") or {}
    if not isinstance(saved_ach, dict):
        saved_ach = {}
    was_initialized = bool(settings.get("gc_ach_initialized", False))
    now_str = db.now_iso()
    newly_unlocked: list[dict[str, Any]] = []
    ach_out: list[dict[str, Any]] = []
    ach_exp_total = 0

    rinne_is_open = bool(settings.get("rinne_unlocked", False)) or bool(saved_ach.get("ach_rinne_window"))
    changed_ach = False
    for a in BUILTIN_ACHIEVEMENTS:
        ok, cur, tgt = _eval_rule(a["rule"], metrics)
        already_ts = saved_ach.get(a["id"])
        is_unlocked = bool(already_ts) or ok
        if is_unlocked and not already_ts:
            saved_ach[a["id"]] = now_str
            already_ts = now_str
            changed_ach = True
            if was_initialized and not silent_init:
                newly_unlocked.append(
                    {
                        "id": a["id"],
                        "icon": a["icon"],
                        "name": a["name"],
                        "desc": a["desc"],
                        "rarity": a["rarity"],
                        "exp": a["exp"],
                    }
                )
        if is_unlocked:
            ach_exp_total += int(a["exp"])
        pct = 100 if is_unlocked else int(min(99, round((cur / max(1.0, tgt)) * 100)))
        is_rinne_cat = (a["category"] == "凛音雪窗")
        is_secret = (a["id"] == "ach_rinne_window") or (is_rinne_cat and not rinne_is_open)
        hide_meta = is_secret and not is_unlocked and (a["id"] == "ach_rinne_window" or not rinne_is_open)
        ach_out.append(
            {
                "id": a["id"],
                "icon": a["icon"] if not hide_meta else "🔒",
                "name": a["name"] if not hide_meta else "？？？",
                "desc": a["desc"] if not hide_meta else "隐藏传说试炼 · 达成神秘条件后揭晓",
                "category": a["category"],
                "rarity": a["rarity"],
                "exp": a["exp"],
                "secret": is_secret,
                "unlocked": is_unlocked,
                "unlocked_at": str(already_ts or ""),
                "current": round(cur, 1),
                "target": tgt,
                "progress_pct": pct,
            }
        )

    if changed_ach or not was_initialized:
        db.update_settings({"gc_unlocked_achievements": saved_ach, "gc_ach_initialized": True})

    # Evaluate challenging dual-path secret Winter-Window ("霜月密约") unlock trial
    inter = metrics.get("interactions") or {}
    path_a = (
        int(inter.get("rhythm_hard_s") or 0) >= 1
        or int(inter.get("rhythm_hard_hispeed") or 0) >= 1
        or int(inter.get("rhythm_hard_ss") or 0) >= 1
        or int(inter.get("breakout_max_clears") or 0) >= 1
        or int(inter.get("quiz_best_streak") or 0) >= 10
        or int(inter.get("snake_best_len") or 0) >= 28
        or int(inter.get("snake_best_score") or 0) >= 1500
    )
    ach_unlocked_other = sum(1 for a in ach_out if a["unlocked"] and a["category"] != "凛音雪窗")
    path_b = (
        (
            float(metrics.get("total_hours") or 0) >= 500
            or (int(metrics.get("active_plats") or 0) >= 5 and int(metrics.get("total_games") or 0) >= 200)
        )
        and int(metrics.get("hof_filled") or 0) >= 9
        and ach_unlocked_other >= 15
        and (
            int(inter.get("gacha_pulls") or 0)
            + int(inter.get("theme_switches") or 0)
            + int(inter.get("exports") or 0)
            + int(inter.get("arcade_plays") or 0)
            + int(inter.get("mascot_pokes") or 0)
        ) >= 9
    )
    rinne_trial_met = bool(path_a or path_b)
    rinne_unlocked = bool(settings.get("rinne_unlocked", False)) or bool(saved_ach.get("ach_rinne_window"))

    ai_titles = settings.get("guild_ai_titles") or []
    if not isinstance(ai_titles, list):
        ai_titles = []
    custom_titles = settings.get("guild_custom_titles") or []
    if not isinstance(custom_titles, list):
        custom_titles = []

    wf_hist = settings.get("gc_weekly_flag_history") or []
    weekly_flag_exp = (
        sum(int(h.get("exp_awarded") or h.get("exp_reward") or 150) for h in wf_hist if isinstance(h, dict))
        if isinstance(wf_hist, list)
        else 0
    )

    return {
        "ok": True,
        "builtin_total": len(BUILTIN_TITLES),
        "builtin_unlocked": unlocked_builtin_count,
        "builtin_titles": titles_out,
        "ai_titles": ai_titles,
        "custom_titles": custom_titles,
        "active_title": str(settings.get("guild_title") or ""),
        "achievements_total": len(BUILTIN_ACHIEVEMENTS),
        "achievements_unlocked": sum(1 for a in ach_out if a["unlocked"]),
        "achievements_exp": ach_exp_total + weekly_flag_exp,
        "weekly_flag_exp": weekly_flag_exp,
        "achievements": ach_out,
        "newly_unlocked": newly_unlocked,
        "rinne_unlocked": rinne_unlocked,
        "rinne_trial_met": rinne_trial_met,
    }


def record_interaction_event(event_key: str, inc: int = 1) -> dict[str, Any]:
    """Record interactive counters or high-score peaks and evaluate achievements atomically."""
    additive = {
        "gacha_pulls", "gacha_ssr", "exports", "mascot_pokes", "theme_switches", "ai_title_gens", "arcade_plays",
        "ai_merge_runs",
        "breakout_clears", "breakout_max_clears", "breakout_max_flawless",
        "rhythm_clears", "rhythm_vocal_clears", "rhythm_full_clears", "rhythm_fc_clears",
        "rhythm_hard_clears", "rhythm_hard_s", "rhythm_hard_hispeed", "rhythm_hard_ss",
        "rinne_unlocked",
        "rinne_talks", "rinne_headpats", "rinne_hair_touches", "rinne_shy_touches", "rinne_clasp_touches",
        "weekly_flags_done", "ticket_exports",
    }
    max_keys = {
        "arcade_best_score", "quiz_best_streak",
        "snake_best_score", "snake_best_len",
        "rhythm_best_combo", "rhythm_producers_count",
        "rinne_zones_count", "rinne_langs_count",
    }
    with _GUILD_LOCK:
        if event_key not in additive and event_key not in max_keys:
            return _evaluate_guild_state_locked()
        settings = db.get_all_settings()
        inter = settings.get("gc_interaction_stats") or {}
        if not isinstance(inter, dict):
            inter = {}
        clamped = max(0, min(10_000_000, int(inc)))
        if event_key in max_keys:
            inter[event_key] = max(int(inter.get(event_key) or 0), clamped)
        else:
            inter[event_key] = int(inter.get(event_key) or 0) + max(1, clamped)
        db.update_settings({"gc_interaction_stats": inter})
        return _evaluate_guild_state_locked()


def generate_ai_guild_titles(style_hint: str = "") -> dict[str, Any]:
    """Use configured AI model to invent 6 bespoke player titles strictly deduplicated against all 200 built-in titles."""
    settings = db.get_all_settings()
    cfg = ai_service._resolve_provider(settings, tier="writer")
    if cfg.get("requires_key", True) and not cfg.get("api_key"):
        cfg = ai_service._resolve_provider(settings, tier="vision")
    if cfg.get("requires_key", True) and not cfg.get("api_key"):
        raise RuntimeError("尚未配置 AI API Key，请先在「设置与 AI」中配置后再生成 AI 专属称号。")

    metrics, vis_games = _collect_metrics()
    top_games = sorted(vis_games, key=lambda g: -int(g.get("total_seconds") or 0))[:22]
    top_lines = [
        f"- {g['name']} ({g['platform']}{('/' + g['sub_platform']) if g.get('sub_platform') else ''}, {int(g.get('total_seconds') or 0)/3600:.1f}h)"
        for g in top_games
    ]
    top_plats = sorted(metrics["plat_hours"].items(), key=lambda kv: -kv[1])[:6]
    top_genres = sorted(metrics["genre_hours"].items(), key=lambda kv: -kv[1])[:6]

    existing_ai = settings.get("guild_ai_titles") or []
    if not isinstance(existing_ai, list):
        existing_ai = []
    existing_custom = settings.get("guild_custom_titles") or []
    if not isinstance(existing_custom, list):
        existing_custom = []

    forbidden_cores: set[str] = set(BUILTIN_TITLE_CORES)
    for item in existing_ai + existing_custom:
        lbl = item.get("label") if isinstance(item, dict) else str(item)
        c = normalize_title_core(lbl)
        if c:
            forbidden_cores.add(c)

    # Include sample existing labels so LLM avoids style/phrase repetition too
    existing_ai_labels = [str(x.get("label") if isinstance(x, dict) else x) for x in existing_ai[-18:]]
    style_clause = f"用户偏好的风格提示：{style_hint.strip()}\n" if style_hint.strip() else ""

    prompt = (
        "你是二次元游戏公会首席命名官，擅长结合玩家的真实游戏履历创作极具个性、幽默、中二又优雅的「冒险者专属称号」。\n"
        "请根据下方这位玩家的真实游戏库档案，量身原创 **8 个全新专属称号**。\n\n"
        "【严格要求】\n"
        "1. 每个称号由「1个合适 Emoji + 空格 + 4~10字中文称号」组成，必须紧扣该玩家的真实本命游戏、跨平台反差或趣味组合（例如把他的几款代表作、跨平台习惯、复古爱好、深夜肝游戏等融合成独一无二的梗！）。\n"
        "2. 严禁使用「海拉鲁常驻居民」「苍蓝星老猎人」「传火褪色者」「千时异界冒险家」「全世代全平台制霸者」「复古主机考古学家」「千游大收藏家」「深夜修仙党」等常见套路称号，也绝不能与下方已生成的称号雷同。\n"
        "3. `rarity` 从 `SR` / `SSR` / `UR` 中按含金量分配；`reason` 用 15~32 字说明为什么这个称号专属于他。\n"
        f"{style_clause}"
        "仅返回严格 JSON：\n"
        '{"titles": [{"label": "🌙 某某专属称号", "rarity": "SSR", "reason": "简短专属理由"}]}\n\n'
        f"【玩家真实档案】\n"
        f"- 全平台总时长：{metrics['total_hours']:.1f}h，总收录 {metrics['total_games']} 款，复古模拟器 {metrics['emu_games']} 款，成就 {metrics['ach_unlocked']} 项\n"
        f"- 主力平台：" + "、".join(f"{k}({v:.1f}h)" for k, v in top_plats) + "\n"
        f"- 偏爱类型：" + "、".join(f"{k}({v:.1f}h)" for k, v in top_genres) + "\n"
        f"- 已有 AI 称号（严禁重复）：{', '.join(existing_ai_labels) if existing_ai_labels else '无'}\n"
        f"- TOP 代表游戏：\n" + "\n".join(top_lines)
    )

    res = ai_service._call_llm(
        cfg,
        [{"type": "text", "text": prompt}],
        expect_json=True,
        temperature=0.85,
    )
    txt = str(res.get("text") or "").strip()
    parsed = ai_service._extract_json(txt)
    if parsed is None:
        m = re.search(r"\{[\s\S]*\}", txt)
        parsed = json.loads(m.group(0)) if m else json.loads(txt)
    raw_list = parsed.get("titles") if isinstance(parsed, dict) else (parsed if isinstance(parsed, list) else [])

    # Re-read latest saved titles under lock so concurrent title edits during the LLM call are never overwritten
    with _GUILD_LOCK:
        latest_settings = db.get_all_settings()
        latest_ai = latest_settings.get("guild_ai_titles") or []
        if not isinstance(latest_ai, list):
            latest_ai = []
        latest_custom = latest_settings.get("guild_custom_titles") or []
        if not isinstance(latest_custom, list):
            latest_custom = []
        live_forbidden: set[str] = set(BUILTIN_TITLE_CORES)
        for item in latest_ai + latest_custom:
            lbl_e = item.get("label") if isinstance(item, dict) else str(item)
            c_e = normalize_title_core(lbl_e)
            if c_e:
                live_forbidden.add(c_e)

        added: list[dict[str, Any]] = []
        skipped_dups = 0
        now_str = db.now_iso()
        for it in raw_list or []:
            if not isinstance(it, dict):
                continue
            lbl = str(it.get("label") or "").strip()
            core = normalize_title_core(lbl)
            if not lbl or len(core) < 3:
                continue
            # STRICT HARD DEDUP against ALL 200 built-in titles + latest AI/custom titles!
            if core in live_forbidden:
                skipped_dups += 1
                continue
            live_forbidden.add(core)
            rar = str(it.get("rarity") or "SSR").upper()
            if rar not in ("R", "SR", "SSR", "UR"):
                rar = "SSR"
            added.append(
                {
                    "id": f"ai_{zlib.crc32(core.encode('utf-8')) % 10000000}",
                    "label": lbl,
                    "rarity": rar,
                    "tip": str(it.get("reason") or "AI 根据你的真实游戏履历专属定制").strip(),
                    "created_at": now_str,
                    "source": "ai",
                }
            )
            if len(added) >= 6:
                break

        merged_ai = added + latest_ai
        # Cap saved AI titles to latest 60
        db.update_settings({"guild_ai_titles": merged_ai[:60]})
        guild_state = record_interaction_event("ai_title_gens", 1)
    return {
        "ok": True,
        "added": added,
        "skipped_duplicates": skipped_dups,
        "model": cfg.get("model") or "",
        "guild": guild_state,
    }


def add_custom_guild_title(label: str) -> dict[str, Any]:
    lbl = str(label or "").strip()
    core = normalize_title_core(lbl)
    if not lbl or len(core) < 2:
        raise ValueError("请输入有效的称号名称（至少 2 个字）")
    if len(lbl) > 26:
        raise ValueError("称号长度请控制在 26 字以内")
    with _GUILD_LOCK:
        settings = db.get_all_settings()
        customs = settings.get("guild_custom_titles") or []
        if not isinstance(customs, list):
            customs = []
        if not any(normalize_title_core(x.get("label") if isinstance(x, dict) else str(x)) == core for x in customs):
            customs.insert(0, {"id": f"usr_{zlib.crc32(core.encode('utf-8')) % 10000000}", "label": lbl, "rarity": "SSR", "tip": "用户自定义专属称号", "source": "custom"})
        db.update_settings({"guild_custom_titles": customs[:40], "guild_title": lbl})
        return {"ok": True, "label": lbl, "guild": _evaluate_guild_state_locked()}


def delete_guild_title(label: str) -> dict[str, Any]:
    core = normalize_title_core(label)
    with _GUILD_LOCK:
        settings = db.get_all_settings()
        ai_t = [x for x in (settings.get("guild_ai_titles") or []) if normalize_title_core(x.get("label") if isinstance(x, dict) else str(x)) != core]
        cu_t = [x for x in (settings.get("guild_custom_titles") or []) if normalize_title_core(x.get("label") if isinstance(x, dict) else str(x)) != core]
        patch: dict[str, Any] = {"guild_ai_titles": ai_t, "guild_custom_titles": cu_t}
        if normalize_title_core(settings.get("guild_title") or "") == core:
            patch["guild_title"] = ""
        db.update_settings(patch)
        return {"ok": True, "guild": _evaluate_guild_state_locked()}
