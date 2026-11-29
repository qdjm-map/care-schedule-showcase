// utils/species-care.js — 宠物详情「物种大类习性」唯一映射层（2026-11-26）
//
// 设计红线：
//  1) 不做「每个物种一套页面」：只按大类出提示卡，档案/记录/操作仍是统一详情壳；
//  2) 优先用后端 pets 接口透出的 species.category / species.subcategory（species 表），
//     没有时才用词表从 species / species_key 推断，并把来源回传给前端标注；
//  3) 这里的 category 是生物大类（snake/lizard/turtle/arachnid），
//     绝不是 species_category_rules 的合规等级（red/yellow/green）；
//  4) 纯 CommonJS、无 Node 内置模块、无 wx 全局 ⇒ 小程序端与 Jest 均可直接 require。

var DISCLAIMER = '以上为通用饲养经验值，不替代个体兽医诊断；请以物种百科和实际状态为准。';

var GROUP_NAMES = {
  'snake-python': '蟒类',
  'snake-boa': '蚺类',
  'snake-colubrid': '蛇类（游蛇/玉米/王蛇等）',
  'snake-other': '蛇类',
  'lizard-gecko': '守宫类',
  'lizard-other': '蜥蜴类',
  'arachnid-tarantula': '捕鸟蛛类',
  'arachnid-other': '蛛形类',
  'turtle-tortoise': '陆龟类',
  'turtle-aquatic': '水龟类',
  'turtle-semi-aquatic': '半水龟类',
  'turtle-other': '龟类',
  'other': '其他物种'
};

// key 全部走 _norm：小写 + 去空格/下划线/连字符
var SUBCATEGORY_GROUP = {
  'python': 'snake-python',
  'boa': 'snake-boa',
  'colubrid': 'snake-colubrid',
  'hognose': 'snake-colubrid',
  'gecko': 'lizard-gecko',
  'skink': 'lizard-other',
  'tarantula': 'arachnid-tarantula',
  'jumpingspider': 'arachnid-other',
  'tortoise': 'turtle-tortoise',
  'aquaticturtle': 'turtle-aquatic',
  'semiaquaticturtle': 'turtle-semi-aquatic',
  '陆龟': 'turtle-tortoise',
  '水龟': 'turtle-aquatic',
  '半水龟': 'turtle-semi-aquatic',
  '泽龟': 'turtle-semi-aquatic',
  '蟒': 'snake-python',
  '蚺': 'snake-boa',
  '游蛇': 'snake-colubrid',
  '守宫': 'lizard-gecko'
};

var CATEGORY_GROUP = {
  'snake': 'snake-other',
  'lizard': 'lizard-other',
  'arachnid': 'arachnid-other',
  'turtle': 'turtle-other'
};

// 顺序即优先级：越具体越靠前。半水龟必须排在「水龟/陆龟/龟」之前。
//
// ★ 2026-11-26 补俗名：此前 `resolveCareGroup` 对「鬃狮蜥」「苏卡达」「智利红玫瑰」
//   「阿根廷泰加」全部落到 other 兜底。这些恰恰是新手最常养的几种，而 other 的后果不是
//   「归错类」这么轻 —— getUvbPlan('other') = null ⇒ 鬃狮蜥**拿不到 UVB 提醒也不再显示
//   「更换 UVB 灯」按钮**，而它是所有爬宠里最依赖 UVB 的一类；苏卡达则拿到 30 天清洁
//   （陆龟实际 7 天）、红玫瑰拿到 30 天（捕鸟蛛实际 90 天，勤翻箱对成体是强应激）。
//   加的是**具体俗名**，不动大类判定逻辑，也不改「黄缘闭壳龟」等有争议分类。
var NAME_RULES = [
  [/半水|泽龟|水陆|semiaquatic|semi[\s_-]*aquatic/i, 'turtle-semi-aquatic'],
  [/陆龟|tortoise|苏卡达|辐射龟|赫曼|豹龟|星龟|饼干龟|sulcata|radiata|hermanni/i, 'turtle-tortoise'],
  [/水龟|巴西龟|草龟|花龟|鳄龟|地图龟|锦龟|aquatic[\s_-]*turtle/i, 'turtle-aquatic'],
  [/龟|turtle/i, 'turtle-other'],
  [/捕鸟蛛|毛蜘蛛|狼蛛|tarantula|grammostola|brachypelma|tliltocatl|红玫瑰|红膝|火脚|金发|卷毛|油彩/i, 'arachnid-tarantula'],
  [/蜘蛛|spider|蝎|scorpion/i, 'arachnid-other'],
  [/守宫|壁虎|gecko/i, 'lizard-gecko'],
  [/蜥蜴|巨蜥|鬣蜥|石龙子|lizard|skink|鬃狮|bearded|泰加|tegu|变色龙|chameleon/i, 'lizard-other'],
  [/蟒|python/i, 'snake-python'],
  [/蚺|boa/i, 'snake-boa'],
  [/蛇|snake|colubrid/i, 'snake-colubrid']
];

// 快捷操作显隐 + 记录重点：与提示文案同处一个文件，避免页面与词表两处写死。
// ★ 只隐藏「确实不适用」的入口，不因为「少见」就隐藏；判据是记录语义不成立。
// 基础信息栅格的「大类口径」（2026-11-26）：pets.length 就一个列，
// 但在不同大类下量的是不同东西 —— 蛛形量足展（对角腿展）、龟鳖量甲长（背甲长），
// 蛇蜥才是体长。这里只换标签，不新增库字段：三端（微信/抖音/支付宝）与后台
// 都读同一个 pets.length，加列会让「同一个数在不同端换个名字」这种事出现两次实现。
var LENGTH_LABEL = {
  'snake-python': '体长',
  'snake-boa': '体长',
  'snake-colubrid': '体长',
  'snake-other': '体长',
  'lizard-gecko': '体长',
  'lizard-other': '体长',
  'arachnid-tarantula': '足展',
  'arachnid-other': '足展',
  'turtle-tortoise': '甲长',
  'turtle-aquatic': '甲长',
  'turtle-semi-aquatic': '甲长',
  'turtle-other': '甲长',
  'other': '体长'
};

// 尺寸录入的提示量级（占位符）：只用于让用户知道「这一格大概填多少」，
// 不是判定依据，也不参与任何计算 —— 量级取自该大类的常见成体范围。
var LENGTH_HINT = {
  'snake-python': '120',
  'snake-boa': '160',
  'snake-colubrid': '90',
  'snake-other': '80',
  'lizard-gecko': '20',
  'lizard-other': '45',
  'arachnid-tarantula': '14',
  'arachnid-other': '16',
  'turtle-tortoise': '24',
  'turtle-aquatic': '13',
  'turtle-semi-aquatic': '15',
  'turtle-other': '12',
  'other': '20'
};

var ACTION_RULES = {
  'snake-python': { hidden: [], focus: '优先记录：蜕皮完整度、拒食次数、体重曲线' },
  'snake-boa': { hidden: [], focus: '优先记录：体重曲线、蜕皮完整度、活动空间' },
  'snake-colubrid': { hidden: [], focus: '优先记录：喂食反应、蜕皮完整度、体重曲线' },
  'snake-other': { hidden: [], focus: '优先记录：温区、蜕皮、拒食趋势' },
  'lizard-gecko': { hidden: [], focus: '优先记录：趾端蜕皮、钙粉补充、体重' },
  'lizard-other': { hidden: [], focus: '优先记录：晒背时长、UVB 更换日期、体重' },
  'arachnid-tarantula': { hidden: [], focus: '优先记录：蜕皮状态、上次喂食日期、湿度' },
  'arachnid-other': { hidden: [], focus: '优先记录：温湿度、喂食间隔、蜕皮' },
  // 龟类记录的是「换甲/甲壳状态」，不是蛇蜥那套 shed 蜕皮记录 ⇒ 隐藏蜕皮入口
  'turtle-tortoise': { hidden: ['molt'], focus: '优先记录：体重、晒背时长、泡水频率' },
  'turtle-aquatic': { hidden: ['molt'], focus: '优先记录：水温、换水日期、晒背时长' },
  'turtle-semi-aquatic': { hidden: ['molt'], focus: '优先记录：水陆活动、晒背时长、水质' },
  'turtle-other': { hidden: ['molt'], focus: '优先记录：先补具体物种、体重、环境清洁' },
  'other': { hidden: [], focus: '优先记录：先补物种信息，再按百科设置环境' }
};

// 首页「待喂食提醒」的大类短名（2026-11-26）。
// 为什么不直接用 GROUP_NAMES：那里 snake-colubrid 写的是「蛇类（游蛇/玉米/王蛇等）」，
// 塞进 20rpx 的提醒副行会折成两行、把「待喂食」卡撑高并挤掉下面的宠物列表首屏。
// 短名只服务提醒这一处，**不替换 GROUP_NAMES** —— 详情页/选育页读的是完整名，信息量要保留。
var GROUP_SHORT = {
  'snake-python': '蟒类',
  'snake-boa': '蚺类',
  'snake-colubrid': '游蛇类',
  'snake-other': '蛇类',
  'lizard-gecko': '守宫类',
  'lizard-other': '蜥蜴类',
  'arachnid-tarantula': '捕鸟蛛',
  'arachnid-other': '蛛形类',
  'turtle-tortoise': '陆龟',
  'turtle-aquatic': '水龟',
  'turtle-semi-aquatic': '半水龟',
  'turtle-other': '龟类',
  'other': '其他物种'
};

// 首页「待喂食提醒」的按大类话术（2026-11-26）。
//
// ★ 只写「喂完之后该注意什么」，**不复述天数、不复述阶段**，三条理由：
//   ① 用户自设喂食提醒时，天数是他自己定的；这里再报一遍物种天数，两条信息当场打架，
//      用户会怀疑系统到底以哪个为准（实际上以他设的为准，见 feeding-schedule ① 分支）；
//   ② 天数与阶段已由调用方拼在事实段里（「每 10 天（成体）」），再说一遍只是占地方；
//   ③ 副行是 20rpx（≈10px）小字、可用宽度约 220px ≈ 22 个汉字，超两行就会撑高卡片。
//      **每条控制在 12 字以内**，改文案时用 scripts/verify_feed_hint_3end.js 卡长度。
//
// 内容口径：取该大类「新手最容易做错的一件事」，不是百科复述。
var FEED_ADVICE = {
  // 蟒蚺的第一杀手是「喂完上手→吐食」，比喂多喂少更常见
  'snake-python': '喂完 2 天别上手',
  'snake-boa': '喂完 2 天别上手',
  // 游蛇代谢快，靠热区消化，喂完立刻降温容易积食
  'snake-colubrid': '喂完保持热区促消化',
  'snake-other': '拒食先查温区别急着换饵',
  // 守宫最大的缺口是钙粉与 D3 比例，不是吃多少
  'lizard-gecko': '钙粉每周 2 次别过量',
  'lizard-other': '喂前先晒背，UVB 到期要换',
  // 蛛形按腹部而非天数喂，蜕皮前必须停食（同批蟋蟀会咬伤蜕皮个体）
  'arachnid-tarantula': '看腹部大小，蜕皮前停食',
  'arachnid-other': '喂食看腹部，蜕皮期停食',
  // 龟类多数要在水里才能吞咽；陆龟靠泡水促排便
  'turtle-tortoise': '先泡水再喂，帮它排便',
  'turtle-aquatic': '水里才吃得下，注意水质',
  'turtle-semi-aquatic': '喂在浅水区，要能上岸',
  'turtle-other': '先补具体物种再定喂法',
  'other': '物种未识别，按保守间隔'
};

// ─────────────────── 照护周期（非喂食类）唯一映射（2026-11-26）───────────────────
//
// 为什么放在 species-care 而不是 care-schedule：
//   feeding-schedule 的「冬季软化」需要问「这只现在是不是在冬化」，care-schedule 又要
//   用 feeding-schedule 的日期工具。两者互相 require 会成环（小程序端不报错，返回
//   undefined 后再调用就是 TypeError，且只在真机偶发）。所以**只吃字符串、不依赖任何
//   日期库**的判定留在这一层，两边都往下引用，环就断了。
//
// 数值口径统一说明：以下是「新手按标准环境操作」的经验值，不替代物种百科与实际状态。
//   凡涉及动物生理的取舍都写在对应表上方，改数值前请读那段理由 —— 这些数字不是随手取的。

// ── UVB 灯管寿命 ──
// ★ 这里算的是「有效 UVB 输出」的寿命，不是「灯还亮着」的寿命。
//   灯管用久了肉眼看着照常亮，UVB 输出已经衰减到不足新灯的三成 —— 这是爬宠代谢性
//   骨病（MBD）最常见、也最容易被主人忽略的成因：主人以为「灯好好的」。
//   厂商标称：T5 HO 荧管约 12 个月；紧凑型/节能型约 6 个月；汞灯 12~18 个月。
//
// 系统一律取 12 个月，三条理由：
//   ① 用户填的是「上次更换日期」，系统并不知道灯型，取短值等于替他假设用了紧凑型；
//   ② 催早了危害大于不催：第 7 个月就弹「该换 UVB 了」，用户会认定系统乱报，
//      进而把整类提醒关掉 —— 比不提醒更糟（Scalewell 的用户访谈里这条被反复提到）；
//   ③ 真用紧凑型的用户可以在宠物设置里把周期改短（后续做），默认值先取保守长值。
//
// ★ 适用面：只有蜥蜴与龟需要。蛇与蛛形类是夜行/伏击/避光动物，装 UVB 反而应激；
//   给它们推「换 UVB」等于教错养法，所以这两族**整族不进表**（不是 days 设 0）。
var UVB_CYCLE_DAYS = {
  'lizard-gecko': 365,
  'lizard-other': 365,
  'turtle-tortoise': 365,
  'turtle-aquatic': 365,
  'turtle-semi-aquatic': 365,
  'turtle-other': 365
};

// ── 清洁 / 换水 ──
// 动作名分两类而不是一个：水龟「换水」和陆龟「清理垫材」是两个动作，
// 统一写成「清洁」用户不知道自己该干什么（要端盆还是铲垫材）。
//
// recordType = 记到 pet_records.type 的字面量。放在这一层而不是让组件按 action 中文字符串
// 去猜：后端统计「上次清洁时间」认的是 'clean' 与 'water' 两个值，猜错就永远统计不到。
var CLEANING_CYCLE = {
  // 蛇类全族：日常捡粪便，垫材整换按 30 天。蛇排泄少，勤换反而扰动。
  'snake-python': { days: 30, action: '清理', recordType: 'clean' },
  'snake-boa': { days: 30, action: '清理', recordType: 'clean' },
  'snake-colubrid': { days: 30, action: '清理', recordType: 'clean' },
  'snake-other': { days: 30, action: '清理', recordType: 'clean' },
  'lizard-gecko': { days: 30, action: '清理', recordType: 'clean' },
  'lizard-other': { days: 30, action: '清理', recordType: 'clean' },
  // 捕鸟蛛 90 天：垫材不发霉、没螨虫就不该翻箱。频繁翻箱对成体是强应激，
  // 母蛛受惊会踢毛甚至踢掉卵囊 —— 这一条与「勤快」相反的行业共识必须写清。
  'arachnid-tarantula': { days: 90, action: '清理', recordType: 'clean' },
  'arachnid-other': { days: 60, action: '清理', recordType: 'clean' },
  // 陆龟每天排便、垫材易潮，7 天整换一次
  'turtle-tortoise': { days: 7, action: '清理', recordType: 'clean' },
  // 水龟/半水龟：部分换水 7 天。全缸换水反而打乱硝化菌，故不给 30 天「大洗」口径。
  'turtle-aquatic': { days: 7, action: '换水', recordType: 'water' },
  'turtle-semi-aquatic': { days: 7, action: '换水', recordType: 'water' },
  'turtle-other': { days: 7, action: '换水', recordType: 'water' },
  'other': { days: 30, action: '清理', recordType: 'clean' }
};

// ── 冬化 / 冬眠 ──
// leadDays = **提前多少天开始停食**，不是「冬化多少天」。
// 为什么要提前停食：低温下消化停滞，胃里留着食物会腐败发酵，是冬化期死亡的头号原因。
// 所以「停食」必须早于「降温」，这段提前量就是 leadDays 的意义。
//
// 分族口径（每条都有出处，别按「都是爬宠」一刀切）：
//   · 蛇类 14 天：等最后一次排便排空肠道（游蛇代谢快，10 天够）
//   · 蚺类 14 天：同蛇类。蚺不是必冬化物种，但繁育者普遍做低温期，故给默认值
//   · 蜥蜴类 14 天
//   · 陆龟 28 天：龟类排空慢，业内按体重提前 3~5 周（Cage 的冬化提醒也用这个口径）
//   · 半水龟 21 天
//
// ★ 故意不配的四类，理由重要：
//   · 守宫类：低温期不叫冬化。豹纹守宫等靠低温刺激繁殖，但新手操作死亡率高，
//     系统不给默认计划（想做的用户自己在宠物设置里填日期）。
//   · 蛛形类：捕鸟蛛不冬化。它只是随室温降低代谢变慢，人为压温会打乱蜕皮周期。
//   · 水龟：家庭饲养的水龟建议加温越冬，不该冬眠。给默认计划等于鼓励高风险操作。
var BRUMATION_PLAN = {
  'snake-python': { leadDays: 14, label: '冬化' },
  'snake-boa': { leadDays: 14, label: '冬化' },
  'snake-colubrid': { leadDays: 10, label: '冬化' },
  'snake-other': { leadDays: 14, label: '冬化' },
  'lizard-other': { leadDays: 14, label: '冬化' },
  'turtle-tortoise': { leadDays: 28, label: '冬眠' },
  'turtle-semi-aquatic': { leadDays: 21, label: '冬眠' }
};

// ── 孵化期（天）──
// 只用于「用户填了产蛋日期、但没填预产期」时补一个倒计时，用户填了就以用户为准。
//
// ★★ 蚺类是卵胎生，直接生幼体，**没有孵化倒计时**。
//   这一条必须显式写 null，不能靠「表里漏配 ⇒ undefined ⇒ 落 other 的 60 天」——
//   那样给一条蚺算出来的「还有 60 天出壳」是凭空的，比不提醒恶劣得多。
//   本项目已经因为「按名字推断生物学属性」踩过一次（Super 命中 50 条里 43 条是线选品系），
//   所以这里宁可显式列 null。
var INCUBATION_DAYS = {
  'snake-python': 60,
  'snake-boa': null,
  'snake-colubrid': 60,
  'snake-other': 60,
  'lizard-gecko': 55,
  'lizard-other': 70,
  'arachnid-tarantula': 40,
  'arachnid-other': 40,
  'turtle-tortoise': 75,
  'turtle-aquatic': 65,
  'turtle-semi-aquatic': 70,
  'turtle-other': 70,
  'other': 60
};

/**
 * UVB 更换周期。不适用的大类返回 null（蛇/蛛形整族不适用，见 UVB_CYCLE_DAYS 注释）。
 * recordType 同上：组件记一笔时直接取，不去猜字面量。
 * @returns {{ days:Number, label:String, recordType:String }|null}
 */
function getUvbPlan(group) {
  var days = UVB_CYCLE_DAYS[group];
  if (!days) return null;
  return { days: days, label: 'UVB 灯', recordType: 'uvb_replace' };
}

/**
 * 清洁/换水周期。所有大类都有值，返回的 action 是「用户要做的动作」而不是分类名。
 * @returns {{ days:Number, action:String, label:String, recordType:String }}
 */
function getCleaningPlan(group) {
  var cfg = CLEANING_CYCLE[group] || CLEANING_CYCLE.other;
  return { days: cfg.days, action: cfg.action, label: cfg.action + '饲养环境', recordType: cfg.recordType || 'clean' };
}

/**
 * 蜕皮阶段。★ 唯一来源：详情页快速记录与首页 molt-record 组件都必须读这里。
 *
 * 为什么不各写一份：`utils/feeding-schedule.isShedPending()` 判定「蒙眼期」靠的是
 * `stage.indexOf('蒙眼') >= 0`，蒙眼期会豁免拒食告警。阶段文案一旦两处不一致
 * （例如一处写「蒙眼」一处写「眼睛发灰」），判定会**静默失效**，表现为
 * 「明明记了蒙眼，还是红字报连续拒食」——不报错，只是结论反了。
 * @returns {String[]}
 */
var MOLT_STAGES = ['蒙眼发灰', '开始蜕皮', '蜕皮中', '完成蜕皮'];

function getMoltStages() {
  return MOLT_STAGES.slice();
}

/**
 * 冬化计划。不适用的大类返回 null（守宫/蛛形/水龟，理由见 BRUMATION_PLAN 注释）。
 * @returns {{ leadDays:Number, label:String }|null}
 */
function getBrumationPlan(group) {
  var cfg = BRUMATION_PLAN[group];
  if (!cfg) return null;
  return { leadDays: cfg.leadDays, label: cfg.label };
}

/**
 * 孵化期天数。蚺类（卵胎生）与未识别物种的处理不同：
 *   · 蚺类 → null（生理上没有这件事，绝不给默认值兜底）
 *   · 表里没有的新大类 → 落 INCUBATION_DAYS.other（60 天，常见爬宠的中间值）
 * @returns {Number|null}
 */
function getIncubationDays(group) {
  if (Object.prototype.hasOwnProperty.call(INCUBATION_DAYS, group)) {
    return INCUBATION_DAYS[group];
  }
  return INCUBATION_DAYS.other;
}

// YYYY-M-D / YYYY-MM-DD / 带时间的串 → 定长 YYYY-MM-DD；非法返回 ''。
// 定长之后**字典序等于时间序**，于是「是不是在冬化窗口内」可以纯字符串比较，
// 不需要 Date（跨端 new Date('2026-12-01') 有 UTC 偏移问题，iOS 也不认短横线格式）。
function _ymd10(v) {
  var s = String(v == null ? '' : v).trim().split(/[ T]/)[0];
  var p = s.split('-');
  if (p.length !== 3) return '';
  var y = p[0], m = p[1], d = p[2];
  if (y.length !== 4 || !m || !d) return '';
  if (m.length === 1) m = '0' + m;
  if (d.length === 1) d = '0' + d;
  if (m.length !== 2 || d.length !== 2) return '';
  return y + '-' + m + '-' + d;
}

/**
 * 冬化窗口状态机 —— **唯一实现**（2026-11-27 降噪层第二批新增）。
 *
 * 为什么要有「状态」而不只是一个 inBrumationWindow 布尔：
 *   降噪要分三档处理，布尔分不出来。
 *     before  （还没开始）→ 该提前停食排空肠道，要提醒（care-schedule 的 phase='pre'）
 *     active  （正在冬化）→ **喂食提醒必须停**：低温下喂食会腐败在胃里，是冬化期死亡的头号原因
 *     after   （已结束）  → 该复食了，要给一次提示（phase='resume'）
 *   「active 期不催喂」是这一批的核心；判定只有这一处，feeding-schedule 与 care-schedule
 *   都读它，避免「一边压了喂食、一边还在报拒食」这种自相矛盾。
 *
 * ★ 关于「只填 start 不填 end」：从 start 起算仍在冬化，不替用户判定「已经结束」。
 *   这条是有代价的（不填 end ⇒ 该宠物喂食提醒永久静音），所以 care-schedule 会在
 *   `active && !hasEnd` 时出一条「补结束日期」的提示，把静音风险显式交回给用户。
 *   不在本函数里偷偷给窗口加一个上限 —— 那等于替用户改了他自己填的数据。
 *
 * ★ 起止填反（start > end，典型是跨年忘改年份：2026-12-01 ~ 2026-02-01）：
 *   旧实现下这种配置**永不 active**，表现为「我明明设了冬化，系统还在催喂」且不报错。
 *   这里显式返回 state='invalid'，由调用方出提示，不再静默。
 *
 * @param {String} winterStart YYYY-MM-DD，空表示没配
 * @param {String} winterEnd   YYYY-MM-DD，空表示没配
 * @param {String} todayYmd    今天
 * @returns {{
 *   state:'unset'|'before'|'active'|'after'|'invalid',
 *   active:Boolean, hasStart:Boolean, hasEnd:Boolean,
 *   start:String, end:String,
 *   daysToStart:(Number|null), daysSinceEnd:(Number|null), daysInWindow:(Number|null)
 * }}
 */
function brumationState(winterStart, winterEnd, todayYmd) {
  return _windowState(winterStart, winterEnd, todayYmd);
}

/**
 * 日期窗口状态机 —— 冬化 / 繁殖**共用这一份实现**（2026-11-27 新增繁殖）。
 *
 * 两个窗口在数学上是同一件事：给一对起止日期，判断今天在窗口前 / 窗口内 / 窗口后，
 * 以及「起止填反」。差别只在**调用方拿它做什么**：
 *   冬化 active ⇒ 喂食提醒**整条停掉**（低温下喂食会腐败在胃里，是冬化期死亡的头号原因）
 *   繁殖 active ⇒ 喂食提醒**照常出**，只换副行文案 + 豁免「连续拒食」告警
 *                （抱卵母体正需要营养堆卵，停喂＝推向难产；发情期公蛇拒食是常态不是病）
 *
 * ★ 所以这里**只返回状态，不做业务决定**。别往这个函数里塞「冬化才停喂」之类的分支 ——
 *   一旦塞进来，另一个窗口就会继承一条它不该有的规则，而且不会报错，只会行为变怪。
 *
 * @param {String} startRaw  YYYY-MM-DD，空表示没配
 * @param {String} endRaw    YYYY-MM-DD，空表示没配
 * @param {String} todayYmd  今天
 * @returns {{state:String, active:Boolean, hasStart:Boolean, hasEnd:Boolean,
 *            start:String, end:String, daysToStart:(Number|null),
 *            daysSinceEnd:(Number|null), daysInWindow:(Number|null)}}
 */
function _windowState(startRaw, endRaw, todayYmd) {
  var s = _ymd10(startRaw);
  var e = _ymd10(endRaw);
  var t = _ymd10(todayYmd);

  var out = {
    state: 'unset', active: false,
    hasStart: !!s, hasEnd: !!e,
    start: s, end: e,
    daysToStart: null, daysSinceEnd: null, daysInWindow: null
  };
  if (!t) return out;                 // 今天都算不出来，一律不判
  if (!s && !e) return out;           // 两个都没填 ⇒ 未配置

  // 起止填反：只在两个都填时才可能
  if (s && e && s > e) { out.state = 'invalid'; return out; }

  if (s && t < s) {
    out.state = 'before';
    out.daysToStart = _dayNum(s) - _dayNum(t);
    return out;
  }
  if (e && t > e) {
    out.state = 'after';
    out.daysSinceEnd = _dayNum(t) - _dayNum(e);
    return out;
  }
  out.state = 'active';
  out.active = true;
  if (s) out.daysInWindow = _dayNum(t) - _dayNum(s);
  return out;
}

// 纯字符串日期 → 天序号。★ 不用 new Date('2026-12-01')：那在 iOS 上要 UTC 偏移 + 格式兼容，
// 本项目已经为此踩过坑。Date.UTC 只吃数字，不解析字符串，没有这两个问题。
function _dayNum(ymd10) {
  var p = String(ymd10).split('-');
  return Math.round(Date.UTC(+p[0], +p[1] - 1, +p[2]) / 86400000);
}

/**
 * 这只宠物今天是否处在**繁殖窗口**内（含首尾两天）。
 *
 * ★ 语义与冬化**相反**，调用前先读一遍：
 *   冬化 active ⇒ 停催喂（低温喂食＝食物腐败在胃里，冬化期死亡的头号原因）
 *   繁殖 active ⇒ **照常催喂**（抱卵母体正需要营养堆卵，停喂＝推向难产/卵泡滞留），
 *                只做两件事：① 换掉副行文案（补钙补水是繁殖期真正要做的事）；
 *                            ② 豁免「连续拒食」告警（发情期拒食是常态，不是病）
 *   「繁殖期停喂」是网上流传最广的错误做法之一，代码里不要出现这种分支。
 *
 * ★ 只填开始不填结束 ⇒ 一直算在窗口内（不替用户猜结果）。代价是拒食告警会长期静默，
 *   但繁殖季本来就有明确终点，用户会填；比「擅自给窗口设上限」安全。
 * ★ 起止填反（跨年忘改年份）⇒ state='invalid' 且 active=false，行为退回未配置。
 *
 * @param {String} breedingStart YYYY-MM-DD，空表示没配
 * @param {String} breedingEnd   YYYY-MM-DD，空表示没配
 * @param {String} todayYmd      今天
 * @returns {{state:String, active:Boolean, hasStart:Boolean, hasEnd:Boolean,
 *            start:String, end:String, daysToStart:(Number|null),
 *            daysSinceEnd:(Number|null), daysInWindow:(Number|null)}}
 */
function breedingState(breedingStart, breedingEnd, todayYmd) {
  return _windowState(breedingStart, breedingEnd, todayYmd);
}

/**
 * 这只宠物今天是否处在冬化窗口内（含首尾两天）。
 *
 * ★ 薄封装 brumationState：保留旧签名给已有调用方（feeding-schedule / care-schedule），
 *   但**判定只有一份**。不要再在这里写一条独立的日期比较 —— 两份判据迟早漂移，
 *   表现是「首页说在冬化所以不催喂，详情页说不在冬化所以标红」。
 *
 * @param {String} winterStart YYYY-MM-DD，空表示没配
 * @param {String} winterEnd   YYYY-MM-DD，空表示没配
 * @param {String} todayYmd   今天
 * @returns {Boolean}
 */
function inBrumationWindow(winterStart, winterEnd, todayYmd) {
  return brumationState(winterStart, winterEnd, todayYmd).active;
}

/**
 * 基础信息栅格的大类口径（前端直接绑定）。
 * 返回 { group, lengthLabel, lengthLabelWithUnit, hideLastMolt }。
 *
 * hideLastMolt 不另立规则：直接复用 ACTION_RULES[group].hidden 里的 'molt'。
 * 「龟类记录的是换甲不是蜕皮」这条判断只允许有一处实现 —— 否则详情 tab 隐藏了、
 * 信息行还亮着「最近蜕皮」，两处判定迟早对不上。
 */
function getFieldLabels(pet) {
  var resolved = resolveCareGroup(pet);
  var label = LENGTH_LABEL[resolved.group] || LENGTH_LABEL.other;
  var rule = ACTION_RULES[resolved.group] || ACTION_RULES.other;
  var isLizard = resolved.group.indexOf('lizard') === 0;
  var isArachnid = resolved.group.indexOf('arachnid') === 0;
  return {
    group: resolved.group,
    lengthLabel: label,
    lengthLabelWithUnit: label + '(cm)',
    lengthPlaceholder: LENGTH_HINT[resolved.group] || LENGTH_HINT.other,
    hideLastMolt: (rule.hidden || []).indexOf('molt') >= 0,
    // ===== 20261126b 物种度量四列的显隐（页面只绑定，别在 WXML 里写判定）=====
    // 蜥蜴/守宫：行业同时记 SVL（吻肛长）和尾长 —— 断尾再生个体、肥尾守宫的尾宽
    //   都要靠这两个数才说得清，「体长」一个数把两者混在一起，量化不了。
    // 蛛形：不量 SVL，量足展（已由 length 承担），真正缺的是龄期（蜕皮次数）。
    //   幼体阶段「几次皮」比「几厘米」更能说明成熟度。
    // 蛇/龟：length 这一列已经够（体长 / 甲长），不重复要 SVL。
    showSvl: isLizard,
    showTailLength: isLizard,
    showInstar: isArachnid,
    svlLabel: '吻肛长',
    svlLabelWithUnit: '吻肛长(cm)',
    tailLabelWithUnit: '尾长(cm)',
    instarLabel: '龄期',
    instarPlaceholder: '如 7（第 7 次蜕皮）'
  };
}

var CARE_GROUPS = {
  'snake-python': {
    summary: '蟒类多为伏击型捕食者，对温区梯度和蜕皮完整度敏感。',
    tips: [
      { title: '温区梯度', text: '饲养箱需同时有冷区和热区，让个体自行选择；不要只测一个点的温度。' },
      { title: '蜕皮观察', text: '蜕皮期检查是否完整脱落，尤其是尾尖和眼罩；残留会勒伤组织。' },
      { title: '喂食节奏', text: '按体况和季节调整频率，喂食后避免频繁上手。' },
      { title: '季节变化', text: '部分个体会季节性停食，先查温湿度再判断是否异常。' }
    ]
  },
  'snake-boa': {
    summary: '蚺类成体体型大、寿命长，空间与攀爬条件比幼体阶段更需要提前规划。',
    tips: [
      { title: '空间规划', text: '按成体尺寸预留长度与攀爬结构，避免幼体盒一直用到成体。' },
      { title: '温区梯度', text: '热区与冷区长期稳定，夜间可小幅回落但不要骤变。' },
      { title: '脱皮与补水', text: '蜕皮前提高湿度或提供湿润躲避，检查尾尖是否残留。' },
      { title: '上手安全', text: '体型大时建议双人/低位操作，避免坠落和应激咬伤。' }
    ]
  },
  'snake-colubrid': {
    summary: '游蛇、玉米蛇、王蛇等活动量较高，躲避与探索空间比单纯保温更重要。',
    tips: [
      { title: '活动空间', text: '提供躲避穴和攀爬枝，减少长期贴壁来回爬的应激表现。' },
      { title: '温区梯度', text: '热区用于消化，冷区用于休息；加热设备务必配温控。' },
      { title: '蜕皮检查', text: '观察眼罩与尾尖是否一次脱净，潮湿垫材要及时更换。' },
      { title: '喂食记录', text: '记录拒食次数与体重曲线，比单次进食量更能反映状态。' }
    ]
  },
  'snake-other': {
    summary: '蛇类普遍依赖外界热源，重点看温区、蜕皮与拒食趋势。',
    tips: [
      { title: '温区梯度', text: '冷热分区并保持稳定，加热设备配温控与防烫隔离。' },
      { title: '蜕皮观察', text: '检查尾尖和眼罩是否完整脱落，必要时调整湿度。' },
      { title: '拒食趋势', text: '连续拒食结合体重与环境记录判断，不要反复强行填喂。' }
    ]
  },
  'lizard-gecko': {
    summary: '守宫类多为夜行或晨昏活动，晒点、UVB 与钙粉补充是长期健康关键。',
    tips: [
      { title: '晒点与 UVB', text: '按物种需求设置晒点和 UVB 距离，定期更换灯管。' },
      { title: '钙粉与维生素', text: '按年龄和繁殖状态补钙，避免过量脂溶性维生素。' },
      { title: '蜕皮与湿度', text: '提供湿润躲避，检查趾端是否残留旧皮。' },
      { title: '尾脂与断尾', text: '断尾后降低打扰并保证营养，尾脂状态不能只看胖瘦。' }
    ]
  },
  'lizard-other': {
    summary: '蜥蜴类通常需要更大的活动空间和明确晒点，UVB 与补钙同样重要。',
    tips: [
      { title: '晒点与 UVB', text: '设置可全身晒到的区域，并按物种调整 UVB 强度。' },
      { title: '活动空间', text: '水平/垂直空间按成体需求预留，布置攀爬与躲藏点。' },
      { title: '补钙', text: '生长与繁殖期需求更高，结合体重和骨态判断。' }
    ]
  },
  'arachnid-tarantula': {
    summary: '捕鸟蛛类对通风和湿度敏感，蜕皮期最脆弱，应把「少打扰」写进日常。',
    tips: [
      { title: '湿度与通风', text: '保持垫材适度湿润但不过湿，避免闷箱和积水。' },
      { title: '蜕皮期禁食', text: '发现仰躺蜕皮不要翻动、不要喂食，移除活饵。' },
      { title: '减少上手', text: '尽量观察代替抓取，防摔伤也防应激踢毛。' },
      { title: '防逃逸', text: '检查盒盖密封与缝隙，幼体用小通风盒。' }
    ]
  },
  'arachnid-other': {
    summary: '蛛形类普遍需要稳定通风与适量湿度，且多数有防御性咬伤或蛰伤风险。',
    tips: [
      { title: '通风与湿度', text: '避免长期潮湿闷闭，按物种区分干燥型与湿润型。' },
      { title: '操作安全', text: '不直接徒手接触，准备长镊与防护，家中有儿童需额外隔离。' },
      { title: '蜕皮期', text: '蜕皮前后减少惊扰并移除活饵。' }
    ]
  },
  'turtle-tortoise': {
    summary: '陆龟需要高 UVB、充足晒背和干燥休息区，饮食以高纤维低蛋白为主。',
    tips: [
      { title: 'UVB 与晒背', text: '灯下可全身晒背，定时更换 UVB 灯管并测距离。' },
      { title: '干燥陆区', text: '垫材保持干燥，设置可完全离开水源的休息区。' },
      { title: '补钙与饮水', text: '定期补钙并保持清洁饮水，泡水后擦干再回箱。' }
    ]
  },
  'turtle-aquatic': {
    summary: '水龟的关键在水质、水温和晒台，离水晒背不是可选项。',
    tips: [
      { title: '水质与过滤', text: '定期换水并清洗过滤，喂食后及时清理残饵。' },
      { title: '水温与晒台', text: '加热棒配温控，晒台要能完全离水并设 UVB。' },
      { title: '晒背行为', text: '长期不晒背需先查水质、水温与晒台可达性。' }
    ]
  },
  'turtle-semi-aquatic': {
    summary: '半水龟（泽龟）需要水陆两栖环境，水区活动、陆区休息晒背都不能缺。',
    tips: [
      { title: '水陆比例', text: '按物种提供可完全上岸的陆区，坡道要缓且防滑。' },
      { title: '水质与水温', text: '浅水区也要保持水质，换水温差不要过大。' },
      { title: '晒台与 UVB', text: '晒台上方设 UVB，观察是否主动上岸晒背。' },
      { title: '离水休息', text: '垫材保持干燥，避免长期泡水导致皮肤问题。' }
    ]
  },
  'turtle-other': {
    summary: '龟类普遍需要 UVB、晒背和清洁环境，水龟与陆龟差异很大，请先确认具体物种。',
    tips: [
      { title: '先确认类别', text: '补物种信息后再看温湿度/水质建议，避免照搬另一类龟的养法。' },
      { title: 'UVB 与晒背', text: '设置可达的晒背点并定期更换 UVB 灯管。' },
      { title: '环境清洁', text: '及时清理残饵和潮湿垫材，减少皮肤与壳部问题。' }
    ]
  },
  'other': {
    summary: '该物种暂无大类别名，先看物种百科的饲养条目，再决定温湿度与喂食方案。',
    tips: [
      { title: '查物种百科', text: '优先按具体物种的百科条目设置环境，不要把爬宠通用值直接套用。' },
      { title: '先补物种信息', text: '完善物种字段后，详情页会自动切换成对应大类的提示。' }
    ]
  }
};

function _norm(v) {
  return String(v == null ? '' : v).toLowerCase().replace(/[\s_\-]/g, '');
}

function _family(group) {
  return String(group || '').split('-')[0];
}

function _fromName(pet) {
  var text = String((pet && pet.species) || '') + ' ' + String((pet && pet.species_key) || '');
  for (var i = 0; i < NAME_RULES.length; i++) {
    if (NAME_RULES[i][0].test(text)) return NAME_RULES[i][1];
  }
  return null;
}

/**
 * 解析宠物的大类 key。
 * 返回 { group, source }；source = species-table | name-fallback | unknown
 */
function resolveCareGroup(pet) {
  if (!pet) return { group: 'other', source: 'unknown' };
  var category = _norm(pet.species_category);
  var subcategory = _norm(pet.species_subcategory);
  var fromTable = !!(category || subcategory);

  var bySub = SUBCATEGORY_GROUP[subcategory] || SUBCATEGORY_GROUP[pet.species_subcategory] || null;
  var byName = _fromName(pet);
  var byCategory = CATEGORY_GROUP[category] || null;

  if (bySub) return { group: bySub, source: 'species-table' };
  if (fromTable) {
    // 有明确大类时，只允许「同科」的词表细化（例如 category=turtle + 名称含半水龟）
    if (byName && byCategory && _family(byName) === _family(byCategory)) {
      return { group: byName, source: 'species-table' };
    }
    return { group: byCategory || 'other', source: 'species-table' };
  }
  if (byName) return { group: byName, source: 'name-fallback' };
  return { group: 'other', source: 'unknown' };
}

/**
 * 给详情页直接消费的习性提示包。
 * 百科照护数据由后端 GET /pets/:id 带出（wikiId/wikiTemp/wikiHumidity/wikiCareGuide），
 * 有就优先展示真实内容；没有就退回词表提示，绝不因为百科缺失而留空白卡。
 */
function getCareTips(pet) {
  var resolved = resolveCareGroup(pet);
  var cfg = CARE_GROUPS[resolved.group] || CARE_GROUPS.other;
  var rule = ACTION_RULES[resolved.group] || ACTION_RULES.other;
  var guide = (pet && Array.isArray(pet.wikiCareGuide)) ? pet.wikiCareGuide.slice(0, 4) : [];
  var wikiId = (pet && pet.wikiId) ? pet.wikiId : null;
  return {
    group: resolved.group,
    groupName: GROUP_NAMES[resolved.group] || GROUP_NAMES.other,
    summary: cfg.summary,
    tips: cfg.tips.map(function(t) { return { title: t.title, text: t.text }; }),
    source: resolved.source,
    // 百科真实照护要点（最多 4 条），空数组表示未命中
    careGuide: guide,
    hasWiki: !!wikiId,
    wikiId: wikiId,
    wikiName: (pet && pet.wikiName) || null,
    wikiTemp: (pet && pet.wikiTemp) || null,
    wikiHumidity: (pet && pet.wikiHumidity) || null,
    hiddenActions: rule.hidden.slice(),
    recordFocus: rule.focus,
    disclaimer: DISCLAIMER
  };
}

/**
 * 性别显示文案：雄性 / 雌性 / 未判定 / 未知。
 * 「未判定」≠「未知」：未知是没录；未判定是**这个阶段根本判不了**——
 *   蛛形要靠蜕皮后的 exuvia 才能定性别，龟类幼体要等成体看尾长/腹甲凹陷。
 * 放在这一层而不是页面里：它和「体长/足展/甲长」一样是按大类的判定，只允许一处实现。
 */
function genderText(gender, group) {
  var g = String(group || '');
  if (gender === 'male') return '雄性';
  if (gender === 'female') return '雌性';
  if (g.indexOf('arachnid') === 0 || g.indexOf('turtle') === 0) return '未判定';
  return '未知';
}

/**
 * 首页「待喂食提醒」的按物种话术。
 *
 * ★ 入参是**已经解析好的 group key**，不是 pet 对象 —— 这是刻意的：
 *   调用方的 group 来自 feeding-schedule.evaluate()，与喂食间隔判定共用同一次
 *   resolveCareGroup。这里如果再拿 pet 解一遍，就存在「间隔按蟒类算、话术按蛇类给」
 *   的对不上风险，而这种不一致不报错、只是文案看着别扭，是最难查的一类 bug。
 *   传 group 而不是 pet，等于从签名上就断掉第二次解析的可能。
 *
 * @param {String} group 大类 key，来自 feedingSchedule.evaluate().group
 * @returns {{ group:String, shortName:String, advice:String }}
 */
function getFeedHint(group) {
  // 未知 key（含 undefined / null / 后台新增大类）统一落 other：
  // 宁可给保守话术，也不要返回空字符串让副行变成一条空白。
  var g = FEED_ADVICE[group] ? group : 'other';
  return {
    group: g,
    shortName: GROUP_SHORT[g] || GROUP_SHORT.other,
    advice: FEED_ADVICE[g]
  };
}

module.exports = {
  resolveCareGroup: resolveCareGroup,
  getCareTips: getCareTips,
  getFieldLabels: getFieldLabels,
  getFeedHint: getFeedHint,
  getUvbPlan: getUvbPlan,
  getCleaningPlan: getCleaningPlan,
  getMoltStages: getMoltStages,
  getBrumationPlan: getBrumationPlan,
  getIncubationDays: getIncubationDays,
  inBrumationWindow: inBrumationWindow,
  brumationState: brumationState,
  breedingState: breedingState,
  genderText: genderText,
  GROUP_NAMES: GROUP_NAMES,
  GROUP_SHORT: GROUP_SHORT,
  ACTION_RULES: ACTION_RULES,
  FEED_ADVICE: FEED_ADVICE,
  LENGTH_LABEL: LENGTH_LABEL,
  LENGTH_HINT: LENGTH_HINT,
  UVB_CYCLE_DAYS: UVB_CYCLE_DAYS,
  CLEANING_CYCLE: CLEANING_CYCLE,
  BRUMATION_PLAN: BRUMATION_PLAN,
  INCUBATION_DAYS: INCUBATION_DAYS,
  DISCLAIMER: DISCLAIMER
};
