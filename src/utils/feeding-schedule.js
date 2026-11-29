// utils/feeding-schedule.js — 喂食节奏判定唯一实现（2026-11-26）
//
// 为什么需要这一层：
//   首页「待喂食提醒」原来对所有宠物硬编码 remindDays = 2，而 pet_reminders 里的
//   喂食提醒只有用户**手动创建**才会有（server/services/feeding-reminder-sync.js 只顺延
//   已有提醒，不会创建）。所以绝大多数用户看到的就是「2 天」这一刀切：
//     · 蟒类成体 7~14 天喂一次 → 第 3 天就报「已 3 天未喂食」并标红；
//     · 守宫幼体要每天喂 → 第 2 天才提醒，反而晚了；
//     · 昨天刚录入、还没记过喂食的宠物 → 直接算 999 天，当场红色报警。
//
// 设计红线：
//   1) 分组映射**不重复实现**：直接用 species-care.resolveCareGroup（同一套 13 大类）；
//   2) 纯 CommonJS，无 wx / 无 Node 内置 ⇒ 小程序端与 Jest 都能直接 require；
//   3) 只做「判定」，不做文案：返回结构化字段，文案由页面拼（改措辞不用动规则）；
//   4) 阶段阈值与 pages/pet-home 的 _resolveStageThresholds 保持同一套默认值（180/730）。
//
// ★ 调整喂食节奏只改 FEED_INTERVAL_DAYS 一处；改完跑：
//     npx jest server/__tests__/feeding-schedule.test.js
//     node scripts/preview_feed_hint.js      （改前/改后文案对照页）
//     node scripts/verify_feed_hint_3end.js  （三端一致性 + 页面真实输出）
//   ⚠ 本注释原写「scripts/preview-feeding-reminders.js」，那个文件**从来不存在**，
//     照着跑只会 MODULE_NOT_FOUND。改文档时别把「计划要写的脚本」写成「已存在的闸门」。

var speciesCare = require('./species-care');

// 各物种大类的喂食间隔（天）。幼体/亚成/成体分档，单位=天。
// 数值口径：达到间隔当天视为「该喂了」，超过 2 天转为紧急（见 URGENT_OVERDUE_DAYS）。
var FEED_INTERVAL_DAYS = {
  'snake-python': { juvenile: 5, subadult: 7, adult: 10 },
  'snake-boa': { juvenile: 5, subadult: 7, adult: 10 },
  'snake-colubrid': { juvenile: 4, subadult: 5, adult: 7 },
  'snake-other': { juvenile: 5, subadult: 7, adult: 10 },
  'lizard-gecko': { juvenile: 1, subadult: 2, adult: 3 },
  'lizard-other': { juvenile: 1, subadult: 2, adult: 3 },
  'arachnid-tarantula': { juvenile: 7, subadult: 10, adult: 14 },
  'arachnid-other': { juvenile: 5, subadult: 7, adult: 10 },
  'turtle-tortoise': { juvenile: 1, subadult: 1, adult: 2 },
  'turtle-aquatic': { juvenile: 1, subadult: 1, adult: 2 },
  'turtle-semi-aquatic': { juvenile: 1, subadult: 1, adult: 2 },
  'turtle-other': { juvenile: 1, subadult: 1, adult: 2 },
  // 未识别物种：保守取小值，宁可提醒早一点也不要不吭声
  other: { juvenile: 2, subadult: 2, adult: 3 }
};

// 逾期多少天转「紧急」（红色）。0 天的意思：达到间隔当天只算「该喂了」，不红。
var URGENT_OVERDUE_DAYS = 2;

// 阶段阈值兜底：必须与 pages/pet-home/pet-home.js 的 FALLBACK_STAGE_DAYS 一致
var FALLBACK_STAGE_DAYS = { subadult: 180, adult: 730 };

// 蜕皮后多少天内不标红：蜕皮期普遍拒食，此时红色催促只会让人关掉提醒
var MOLT_SOFTEN_DAYS = 7;

// 蒙眼（发灰）后最多顺延多少天。蒙眼到真正蜕完通常 5~10 天，取 10 天封顶：
// ★ 必须封顶。用户记了「蒙眼」却忘了记「完成蜕皮」时，没有上限就等于永久静音 ——
//   这正是本项目最忌讳的那类「不报错、也不提示」的失效。
var SHED_PENDING_DAYS = 10;

// 冬季（12/1/2 月）对蛇类与蛛形类只降级不隐藏：很多个体季节性停食，
// 但幼体不休眠，所以幼体不适用。要关掉这条把集合清空即可。
// ★ 2026-11-26：这已经**降级为兜底**。主判据是用户自己填的 pets.winter_start/end
//   （见 _isWinterDormant ①）。月份判断只在「用户没配」时生效 —— 那时系统没有任何
//   个体信息，按月份猜至少比不降噪好；一旦有了真实日期就必须让位。
var WINTER_MONTHS = [12, 1, 2];
var WINTER_SOFTEN_FAMILY = { snake: true, arachnid: true };

var STAGE_LABEL = { juvenile: '幼体', subadult: '亚成体', adult: '成体', unknown: '阶段未知' };

// ────────────────────────── 日期工具 ──────────────────────────
// 一律按「本地墙钟的 YYYY-MM-DD」比较，绝不用 new Date('YYYY-MM-DD')（UTC 解析会差 8 小时，
// 北京时间 00:00–08:00 会被算成前一天）。iOS 也不认 'YYYY-MM-DD'，故手工解析。
function parseYmd(v) {
  if (!v) return null;
  if (v instanceof Date) {
    return isNaN(v.getTime()) ? null : new Date(v.getFullYear(), v.getMonth(), v.getDate());
  }
  var s = String(v).trim().split(/[ T]/)[0];
  var p = s.split('-');
  if (p.length !== 3) return null;
  var y = parseInt(p[0], 10), m = parseInt(p[1], 10), d = parseInt(p[2], 10);
  if (!y || !m || !d) return null;
  return new Date(y, m - 1, d);
}

function ymd(date) {
  function p2(n) { return n < 10 ? '0' + n : '' + n; }
  return date.getFullYear() + '-' + p2(date.getMonth() + 1) + '-' + p2(date.getDate());
}

/** 两个日期相差多少天（to - from）。任一无效返回 null —— 绝不返回 999 这种哨兵值。 */
function daysBetween(from, to) {
  var a = parseYmd(from), b = parseYmd(to);
  if (!a || !b) return null;
  return Math.round((b.getTime() - a.getTime()) / 86400000);
}

// ────────────────────────── 阶段解析 ──────────────────────────
/**
 * 解析成长阶段：juvenile | subadult | adult | null
 * 优先用调用方已算好的 pet.ageDisplay.stage（首页没有，详情页有），
 * 否则用 birthDate + 物种阈值推算，阈值口径与 pet-home 的 _resolveStageThresholds 相同。
 */
function resolveStage(pet, todayYmd) {
  var s = pet && pet.ageDisplay && pet.ageDisplay.stage;
  if (s === '幼体') return 'juvenile';
  if (s === '亚成体') return 'subadult';
  if (s === '成年' || s === '成体') return 'adult';

  var ageDays = daysBetween(pet && pet.birthDate, todayYmd);
  if (ageDays === null || ageDays < 0) return null;

  var a = parseInt(pet.species_adult_days, 10);
  var sd = parseInt(pet.species_subadult_days, 10);
  // 两端都有效且 subadult < adult 才采信；只配一边会让 0~adult 全落亚成体、幼体消失
  var usable = !isNaN(a) && !isNaN(sd) && a > 0 && sd > 0 && sd < a;
  var th = usable ? { subadult: sd, adult: a } : FALLBACK_STAGE_DAYS;

  if (ageDays < th.subadult) return 'juvenile';
  if (ageDays < th.adult) return 'subadult';
  return 'adult';
}

// ────────────────────────── 间隔解析 ──────────────────────────
/**
 * 该宠物应多久喂一次。
 * @returns {{ intervalDays:Number, group:String, groupName:String, stage:String,
 *             stageLabel:String, stageKnown:Boolean, source:String }}
 *   stageKnown=false 时按成体间隔走：宁可提醒晚一点，也不要对幼体以外的个体
 *   用短间隔天天催（催错了用户就会关掉整个提醒）。
 */
function getFeedInterval(pet, todayYmd) {
  var resolved = speciesCare.resolveCareGroup(pet || {});
  var group = resolved.group;
  var table = FEED_INTERVAL_DAYS[group] || FEED_INTERVAL_DAYS.other;

  var stage = resolveStage(pet, todayYmd);
  var stageKnown = !!stage;
  var stageKey = stage || 'adult';

  return {
    intervalDays: table[stageKey],
    group: group,
    groupName: speciesCare.GROUP_NAMES[group] || speciesCare.GROUP_NAMES.other,
    stage: stageKey,
    stageLabel: STAGE_LABEL[stageKnown ? stageKey : 'unknown'],
    stageKnown: stageKnown,
    source: resolved.source
  };
}

// ────────────────────────── 软化判定 ──────────────────────────
/** 最近 MOLT_SOFTEN_DAYS 天内有没有蜕皮记录（龟类不记蜕皮，自然为 false） */
function _moltedRecently(pet, todayYmd) {
  var list = (pet && pet.records && pet.records.molt) || [];
  if (!list.length) return false;
  var latest = null;
  for (var i = 0; i < list.length; i++) {
    var d = daysBetween(list[i] && list[i].date, todayYmd);
    if (d === null || d < 0) continue;
    if (latest === null || d < latest) latest = d;
  }
  return latest !== null && latest <= MOLT_SOFTEN_DAYS;
}

/**
 * 现在是否处在「蒙眼（发灰）之后、真正蜕完之前」这段窗口里。
 *
 * 为什么需要它：蒙眼是蜕皮的前兆（行业里叫 in blue / 发灰），这段时间蛇/守宫基本不吃 ——
 * 不是生病，是它根本看不见、也不想动。此时催喂是纯噪音，喂下去还可能吐。
 * 原实现只认「已经蜕完了」（_moltedRecently，蜕皮日后 7 天），**蜕皮前这段完全没覆盖**。
 *
 * 判据只用一条记录：**最近一条蜕皮类记录的阶段是「蒙眼」**。
 *   · 用户记了「完成蜕皮」⇒ 最近一条不是蒙眼 ⇒ 自动恢复催喂，不需要额外判断；
 *   · 用户只记了「蒙眼」忘了收尾 ⇒ 由 SHED_PENDING_DAYS 封顶，10 天后自动恢复；
 *   · 存量数据 note 为空（阶段串为 ''）⇒ 不算蒙眼，行为与改造前完全一致。
 *
 * @param {Object} pet 需含 records.molt = [{ date, stage }]
 * @param {String} todayYmd
 * @returns {Boolean}
 */
function isShedPending(pet, todayYmd) {
  var list = (pet && pet.records && pet.records.molt) || [];
  var latest = null;
  for (var i = 0; i < list.length; i++) {
    var it = list[i] || {};
    var d = String(it.date == null ? '' : it.date).trim().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
    // 同一天有多条时，后写入的（阶段更靠后）应当胜出；列表本身按 created_at ASC 给，
    // 所以「>=」而不是「>」—— 否则同日的「完成蜕皮」会被同日的「蒙眼」压住。
    if (!latest || d >= latest.date) latest = { date: d, stage: String(it.stage == null ? '' : it.stage) };
  }
  if (!latest) return false;
  if (latest.stage.indexOf('蒙眼') < 0) return false;
  var gap = daysBetween(latest.date, todayYmd);
  if (gap === null || gap < 0) return false;
  return gap <= SHED_PENDING_DAYS;
}


/** 冬季 + 蛇/蛛形 + 非幼体 ⇒ 季节性停食，降级 */
/**
 * 现在是否处于「季节性停食」状态。
 *
 * 两级判据，优先级明确，不构成两套实现：
 *   ① **个体配置**：用户填了 pets.winter_start / winter_end ⇒ 以真实日期为准。
 *      冬化期间拒食是设计内的事，这时候红色催食是在推用户犯错（低温下喂食会腐败在胃里，
 *      是冬化期死亡的头号原因），所以必须降级。
 *   ② **月份兜底**：用户没配任何日期时，按 12/1/2 月 + 蛇/蛛形 + 非幼体猜。
 *      这是没有个体信息时的降级，不是另一套规则。
 *
 * 幼体保护只作用于 ②：用户明确给自己幼体设了冬化日期，那是他的决定，系统不替他改。
 */
function _isWinterDormant(pet, group, stage, todayYmd) {
  if (pet && speciesCare.inBrumationWindow(pet.winterStart, pet.winterEnd, todayYmd)) return true;

  var d = parseYmd(todayYmd);
  if (!d) return false;
  if (WINTER_MONTHS.indexOf(d.getMonth() + 1) === -1) return false;
  var family = String(group || '').split('-')[0];
  if (!WINTER_SOFTEN_FAMILY[family]) return false;
  return stage !== 'juvenile';
}

// ────────────────────────── 主判定 ──────────────────────────
/**
 * 判定某只宠物当前是否该喂。
 *
 * @param {Object} pet  需含 lastFeed / nextFeedRemind / records.molt / species_category
 *                      / species_subcategory / birthDate / species_adult_days 等
 * @param {String} todayYmd 今天（YYYY-MM-DD），由调用方传入以保持纯函数可测
 * @returns {{
 *   due:Boolean, urgent:Boolean, reason:String,
 *   neverRecorded:Boolean, daysSince:(Number|null), daysOverdue:(Number|null),
 *   intervalDays:Number, group:String, groupName:String,
 *   stage:String, stageLabel:String, stageKnown:Boolean,
 *   softened:(String|null), brumationState:(String|undefined), source:String
 * }}
 *   reason: 'reminder'  用户自设的喂食提醒到期
 *           'interval'  按物种间隔到期
 *           'never'     从没记过喂食（提示记账，不标红）
 *           'none'      未到期
 *           'covered'   提醒已被「更晚的一次喂食」覆盖（历史脏数据双保险）
 *   softened: 'brumation' 冬化中（用户填了 winter_start/end 且今天在窗口内）
 *                          ★ 此时 **due=false**，整条提醒不出；reason 保留原判定便于排查
 *             'winter'    月份兜底猜的季节性停食（只降 red→yellow，仍然出）
 *             'molt'      最近 7 天蜕皮过（只降级，仍然出）
 *   breeding: true 今天在繁殖窗口内（pets.breeding_start/end）
 *                          ★ 与 softened **语义相反**：什么都不压，due/urgent 原样。
 *                            页面据此把副行换成「繁殖期可能拒食，注意补水补钙」。
 *                            不要把它并进 softened —— 那个字段的契约是「这条已经降级了」。
 */
function evaluate(pet, todayYmd) {
  var today = todayYmd || ymd(new Date());
  var info = getFeedInterval(pet, today);
  var base = {
    due: false,
    urgent: false,
    reason: 'none',
    neverRecorded: false,
    daysSince: null,
    daysOverdue: null,
    intervalDays: info.intervalDays,
    group: info.group,
    groupName: info.groupName,
    stage: info.stage,
    stageLabel: info.stageLabel,
    stageKnown: info.stageKnown,
    softened: null,
    // 繁殖窗口：只在 _soften 里被置 true，其余情况恒 false。
    // 显式给默认值而不是「缺字段当 false」——页面判 r.breeding 时不用担心 undefined，
    // 也避免以后有人给这个字段换成字符串值时静默变成 true。
    breeding: false,
    breedingState: null,
    source: info.source
  };

  // ① 用户自设了喂食提醒 → 以用户设定为准（尊重人工配置优先）
  if (pet && pet.nextFeedRemind) {
    var toRemind = daysBetween(pet.nextFeedRemind, today); // 正数 = 已逾期
    var fedAfter = !!pet.lastFeed && String(pet.lastFeed) >= String(pet.nextFeedRemind);
    if (toRemind !== null && toRemind >= 0 && !fedAfter) {
      base.due = true;
      base.reason = 'reminder';
      base.daysOverdue = toRemind;
      base.daysSince = daysBetween(pet.lastFeed, today);
      base.urgent = toRemind >= URGENT_OVERDUE_DAYS;
      return _soften(base, pet, today);
    }
    // 未到期，或到期前已经喂过（存量脏数据）⇒ 不提醒
    base.reason = fedAfter ? 'covered' : 'none';
    return base;
  }

  // ② 从没记过喂食 ⇒ 只提示「记一笔」，绝不标红。
  //    原来 _daysAgo('') 返回 999，导致昨天刚建的宠物今天就红色报警。
  if (!pet || !pet.lastFeed) {
    base.due = true;
    base.neverRecorded = true;
    base.reason = 'never';
    // 冬化期连「记一笔」也不催：这时用户最不需要的就是「你还没喂」
    return _soften(base, pet, today);
  }

  // ③ 按物种间隔
  var days = daysBetween(pet.lastFeed, today);
  if (days === null) {
    base.due = true;
    base.neverRecorded = true;
    base.reason = 'never';
    // 冬化期连「记一笔」也不催：这时用户最不需要的就是「你还没喂」
    return _soften(base, pet, today);
  }
  if (days < 0) {
    // 喂食日期在未来（时区/手填错误）⇒ 当作刚喂过，不催
    base.reason = 'none';
    base.daysSince = days;
    return base;
  }

  base.daysSince = days;
  base.daysOverdue = days - info.intervalDays;
  base.due = base.daysOverdue >= 0;
  if (!base.due) return base;

  base.reason = 'interval';
  base.urgent = base.daysOverdue >= URGENT_OVERDUE_DAYS;
  return _soften(base, pet, today);
}

/**
 * 决定一条已经判为「该喂」的提醒：还出不出、要不要标红。
 *
 * ★ 2026-11-27 降噪层第二批：冬化期从「只降级」改成 **due=false（整条不出）**。
 *   旧行为是「红色变黄色」——本质还是「别急，但记得喂」。这在冬化期是错的：
 *   低温下胃里没有消化能力，食物会在胃里腐败，这是冬化期死亡的头号原因。
 *   主流产品的做法一致：冬化窗口内直接停掉喂食任务。
 *
 * ★ 只有**用户自己填的日期**才停催喂。月份兜底（_isWinterDormant 的 ② 分支）只降级：
 *   那是没有任何个体配置时系统的猜测，靠猜就把喂食提醒整个关掉，比多催一次危险得多。
 *   「用户明确配置 ⇒ 尊重；系统猜 ⇒ 只降噪」这条界线必须守住，别一锅端。
 *
 * ★ 顺序：冬化 > 蒙眼 > 蜕皮 > 月份兜底。旧顺序是先蜕皮，
 *   导致「冬化期刚蜕皮」的宠物 softened 记成 'molt'，页面副行写「蜕皮期拒食正常」——
 *   把一个可能致命的判断（冬化期喂食）说成了无害的（蜕皮期不吃）。
 *
 * ★ 2026-11-27 补蒙眼（发灰）：蜕皮**前**那段同样不吃，原来完全没覆盖。
 *   它必须放在 `if (!base.urgent) return base;` **之前** —— 否则「已逾期但还不够红」
 *   的那只照样弹「该喂了」，等于没顺延（逾期 0~1 天时 urgent=false，正好是这个区间）。
 */
function _soften(base, pet, todayYmd) {
  var st = speciesCare.brumationState(pet && pet.winterStart, pet && pet.winterEnd, todayYmd);
  if (st.active) {
    base.due = false;
    base.urgent = false;
    base.neverRecorded = false;
    base.softened = 'brumation';
    base.brumationState = st.state;
    return base;
  }
  if (isShedPending(pet, todayYmd)) {
    base.due = false;
    base.urgent = false;
    base.neverRecorded = false;
    base.softened = 'shed';
    return base;
  }
  // ★ 繁殖窗口**一个字都不抑制**，只挂标记（2026-11-27）。
  //   「繁殖期停喂」是网上流传最广的错误做法：抱卵母体正需要营养堆卵，产蛋后消耗最大，
  //   停喂＝把母体推向难产 / 卵泡滞留。发情期公蛇拒食是常态，但那不等于该停催——
  //   拒食是**用户观察到的结果**，催喂是**系统按节奏提的醒**，两者不冲突。
  //   所以这里只让页面把副行换成「繁殖期可能拒食，注意补水补钙」，
  //   due / urgent / neverRecorded 一律不动。要不要真喂，由用户看着那只宠物决定。
  var br = speciesCare.breedingState(pet && pet.breedingStart, pet && pet.breedingEnd, todayYmd);
  if (br.active) {
    base.breeding = true;
    base.breedingState = br.state;
  }
  if (!base.urgent) return base;
  if (_moltedRecently(pet, todayYmd)) {
    base.urgent = false;
    base.softened = 'molt';
    return base;
  }
  if (_isWinterDormant(pet, base.group, base.stage, todayYmd)) {
    base.urgent = false;
    base.softened = 'winter';
  }
  return base;
}

/** 排序键：紧急优先 → 逾期多的优先 → 未记录垫后 → petId 兜底（排序必须完备，不留 0） */
function compare(a, b) {
  if (a.urgent !== b.urgent) return a.urgent ? -1 : 1;
  var ao = a.daysOverdue === null ? -Infinity : a.daysOverdue;
  var bo = b.daysOverdue === null ? -Infinity : b.daysOverdue;
  if (ao !== bo) return bo - ao;
  if (a.neverRecorded !== b.neverRecorded) return a.neverRecorded ? 1 : -1;
  var ai = String(a.petId == null ? '' : a.petId);
  var bi = String(b.petId == null ? '' : b.petId);
  return ai < bi ? -1 : (ai > bi ? 1 : 0);
}

module.exports = {
  FEED_INTERVAL_DAYS: FEED_INTERVAL_DAYS,
  URGENT_OVERDUE_DAYS: URGENT_OVERDUE_DAYS,
  FALLBACK_STAGE_DAYS: FALLBACK_STAGE_DAYS,
  MOLT_SOFTEN_DAYS: MOLT_SOFTEN_DAYS,
  SHED_PENDING_DAYS: SHED_PENDING_DAYS,
  isShedPending: isShedPending,
  STAGE_LABEL: STAGE_LABEL,
  parseYmd: parseYmd,
  ymd: ymd,
  daysBetween: daysBetween,
  resolveStage: resolveStage,
  getFeedInterval: getFeedInterval,
  evaluate: evaluate,
  compare: compare
};
