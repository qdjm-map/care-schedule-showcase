// utils/care-schedule.js — 非喂食类照护提醒判定唯一实现（2026-11-26）
//
// 为什么需要这一层：
//   改造前首页只有「待喂食」一类提醒。行业调研发现差距**不在类型少**，
//   而在「谁负责算下一次」：主流产品的提醒几乎全部由系统按物种算，用户只管点完成；
//   而本产品除喂食外全部要用户手动建提醒 ⇒ 提醒覆盖率长期偏低
//   （模板只有 4 类 11 行，绝大多数宠物身上只剩喂食一类）。
//   本文件把「UVB 灯寿命 / 清洁换水 / 连续拒食 / 孵化倒计时 / 冬化停食」这五类
//   从「等用户建」改成「系统按物种算」。
//
// 设计红线：
//   1) 分组与周期**不重复实现**：全部走 species-care 的 13 大类映射；
//   2) 日期工具也**不重复实现**：直接复用 feeding-schedule 的 parseYmd/ymd/daysBetween
//      —— 那三个函数处理了「UTC 差 8 小时」「iOS 不认 YYYY-MM-DD」两个已踩过的坑，
//      这里再写一份必然只修到其中一处；
//   3) 输出 item 与首页喂食条目**同形**（urgent / daysOverdue / neverRecorded / petId），
//      这样两类条目可以混在同一个列表里排序，页面不需要两套渲染；
//   4) 文案与数字同处一个函数：文案要引用判定结果（「已超期 35 天」），
//      拆开就一定出现「改了阈值忘了改文案」的漂移。
//
// ★ 改任何一个周期或阈值只改本文件 / species-care 一处；改完跑：
//     node scripts/verify_care_schedule.js   （判定边界 + 三端一致 + 页面真实输出）
//     node scripts/_mut_care_schedule.js     （变异测试：证明判据真的会红）

var speciesCare = require('./species-care');
var feedingSchedule = require('./feeding-schedule');

var parseYmd = feedingSchedule.parseYmd;
var ymd = feedingSchedule.ymd;
var daysBetween = feedingSchedule.daysBetween;

// ────────────────────────── 阈值 ──────────────────────────

// UVB 超期多少天转红。取 30 天：灯管已经「过期一个月」还没换，UVB 输出基本见底，
// 这时不红就等于默认放任 MBD 风险。
var UVB_URGENT_OVERDUE_DAYS = 30;

// 清洁/换水的红色判据是「又整整过了一个周期」（逾期天数 ≥ 周期本身），而不是固定天数。
// 为什么：换水周期 7 天、捕鸟蛛清箱周期 90 天，用同一个固定值必然一边过吵一边过静。
var CLEAN_URGENT_RATIO = 1;

// 连续拒食：3 次无条件告警（一种通行口径），2 次只在有体重下降证据时才提。
// ★ 为什么 2 次要加体重条件（另一种通行口径）：
//   蜕皮前、季节性停食、发情期都会连续拒食两次，这是正常的；
//   只按次数报会让用户每周都看到红色，最后关掉整类提醒。有体重下降才是真信号。
var REFUSE_ALERT_STREAK = 3;
var REFUSE_WATCH_STREAK = 2;
// 体重下降多少算「真信号」：5%。低于 5% 在称重误差（±2g/消化状态）范围内，不算证据。
var WEIGHT_DROP_PCT = 5;

// 孵化：预计出壳前 14 天开始提醒（够时间准备育幼盒/加湿），逾期超 10 天才转红
// （龟蛋/守宫蛋晚出壳几天很常见，红了会让人以为蛋坏了去开箱）。
var HATCH_SOON_DAYS = 14;
var HATCH_OVERDUE_URGENT_DAYS = 10;

// 冬化结束后几天内提示「可以复食」。7 天窗口：再长就变成天天提醒。
var BRUMATION_RESUME_WINDOW_DAYS = 7;

// 未记录（从没填过更换/清洁日期）的提示：**每类最多 1 条**，理由见 buildForUser 注释。
var SETUP_MAX_PER_TYPE = 1;

// ────────────────────────── 工具 ──────────────────────────

function _petId(pet) {
  return pet && pet.id != null ? pet.id : null;
}

function _petName(pet) {
  var n = pet && pet.name;
  return n ? String(n) : '这只宠物';
}

/** 兼容两种形状：直接给日期串，或给 { date, ... } 对象（后端可能两种都给） */
function _dateOf(v) {
  if (!v) return '';
  if (typeof v === 'object') return v.date || v.recorded_at || '';
  return String(v);
}

function _addDays(baseYmd, n) {
  var d = parseYmd(baseYmd);
  if (!d) return '';
  return ymd(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n));
}

function _int(v) {
  var n = parseInt(v, 10);
  return isNaN(n) ? null : n;
}

/**
 * 造一个与首页喂食条目同形的 item。
 * 所有字段都显式给默认值：绝不留 undefined —— 页面 {{}} 里 undefined 会渲染成空串
 * 而不报错，于是「缺字段」永远查不出来（本项目踩过：WXML 里 NaN/Infinity 静默显示）。
 *
 * ★ 额外载荷（periodDays / streak / eggCount…）**原样合并**，不做白名单过滤。
 *   第一版写成只拷固定字段，结果 evaluateClutch 的 daysToHatch、evaluateRefusal 的
 *   streak 全被静默丢掉 —— 页面拿不到数的字段又不会报错，这类 bug 只能靠验收脚本抓。
 */
function _item(cfg) {
  var urgent = !!cfg.urgent;
  var out = {
    type: cfg.type,
    icon: cfg.icon,
    petId: cfg.petId,
    petName: cfg.petName,
    group: cfg.group || '',
    urgent: urgent,
    daysOverdue: cfg.daysOverdue === undefined ? null : cfg.daysOverdue,
    neverRecorded: !!cfg.neverRecorded,
    color: cfg.color || (urgent ? '#EF4444' : '#F59E0B'),
    text: cfg.text || '',
    hint: cfg.hint || ''
  };
  for (var k in cfg) {
    if (!Object.prototype.hasOwnProperty.call(cfg, k)) continue;
    if (Object.prototype.hasOwnProperty.call(out, k)) continue;
    out[k] = cfg[k];
  }
  return out;
}

// ────────────────────────── UVB 灯寿命 ──────────────────────────
/**
 * 「用户自设的提醒优先」这条规则只写一处，UVB 与清洁共用。
 *
 * 与 feeding-schedule ① 分支完全同构（那边早就是这么做的），理由也一样：
 *   用户自己设了提醒日期，就说明他不想用系统默认节奏。这时候再按周期算一次，
 *   会出现「提醒说 3 号换水、首页说已 12 天未换水」两个日期互相打架。
 *
 * @returns {Object} { hit:true, due:Boolean, daysOverdue:Number } | { hit:false }
 *   hit=false 表示用户没设这类提醒，调用方走周期判定
 */
function _reminderOverride(pet, field, todayYmd) {
  var v = pet && pet[field];
  if (!v) return { hit: false };
  var toRemind = daysBetween(v, todayYmd); // 正数 = 已逾期
  if (toRemind === null) return { hit: false };
  return { hit: true, due: toRemind >= 0, daysOverdue: toRemind };
}

/**
 * 判定 UVB 是否需要更换。
 * 不适用的大类（蛇/蛛形整族）返回 null —— 给不需要 UVB 的动物推换灯是教错养法。
 * 从没填过更换日期的，返回 neverRecorded 条目（不标红，只提示记一笔）。
 *
 * @param {Object} pet 需含 species_category/species_subcategory/species/lastUvbChange/nextUvbRemind
 * @param {String} todayYmd
 * @returns {Object|null}
 */
function evaluateUvb(pet, todayYmd) {
  if (!pet) return null;
  var today = todayYmd || ymd(new Date());
  var resolved = speciesCare.resolveCareGroup(pet);
  var plan = speciesCare.getUvbPlan(resolved.group);
  if (!plan) return null;

  var id = _petId(pet);
  var name = _petName(pet);

  // ① 用户自设的 UVB 提醒优先（来源：reminder_templates 的 uvb 模板套用）
  var ov = _reminderOverride(pet, 'nextUvbRemind', today);
  if (ov.hit) {
    if (!ov.due) return null;
    return _item({
      type: 'uvb', icon: 'uv', petId: id, petName: name, group: resolved.group,
      urgent: ov.daysOverdue >= UVB_URGENT_OVERDUE_DAYS, daysOverdue: ov.daysOverdue,
      text: name + (ov.daysOverdue > 0 ? ' 的 UVB 已超期 ' + ov.daysOverdue + ' 天' : ' 的 UVB 今天到期'),
      hint: '你自己设的提醒 · 灯还亮但 UVB 已衰减',
      periodDays: plan.days,
      recordType: plan.recordType
    });
  }

  var last = _dateOf(pet.lastUvbChange);

  if (!last) {
    return _item({
      type: 'uvb', icon: 'uv', petId: id, petName: name, group: resolved.group,
      neverRecorded: true, urgent: false, daysOverdue: null,
      text: name + ' 尚未记录 UVB 更换',
      hint: '记一笔就开始算：每 ' + plan.days + ' 天换一次',
      periodDays: plan.days,
      recordType: plan.recordType
    });
  }

  var elapsed = daysBetween(last, today);
  if (elapsed === null || elapsed < 0) return null;
  var overdue = elapsed - plan.days;
  if (overdue < 0) return null;

  var urgent = overdue >= UVB_URGENT_OVERDUE_DAYS;
  return _item({
    type: 'uvb', icon: 'uv', petId: id, petName: name, group: resolved.group,
    urgent: urgent, daysOverdue: overdue,
    // 副行必须解释「为什么要换」：主人的直觉是「灯还亮着啊」，
    // 不点破「亮 ≠ 有 UVB」这条，提醒在他看来就是系统瞎报。
    text: name + (overdue > 0 ? ' 的 UVB 已超期 ' + overdue + ' 天' : ' 的 UVB 今天到期'),
    hint: '灯还亮但 UVB 已衰减 · 每 ' + plan.days + ' 天换一次',
    periodDays: plan.days,
    elapsedDays: elapsed,
    recordType: plan.recordType
  });
}

// ────────────────────────── 清洁 / 换水 ──────────────────────────
// 动作名（清理 / 换水）来自 species-care.CLEANING_CYCLE，不在这里按大类再写一遍：
// 水龟「换水」和陆龟「清理垫材」是两个动作，页面上说错动作比说错天数更让人困惑。
function evaluateCleaning(pet, todayYmd) {
  if (!pet) return null;
  var today = todayYmd || ymd(new Date());
  var resolved = speciesCare.resolveCareGroup(pet);
  var plan = speciesCare.getCleaningPlan(resolved.group);

  var id = _petId(pet);
  var name = _petName(pet);
  var act = plan.action;

  // ① 用户自设的清洁/换水提醒优先（同 UVB，见 _reminderOverride 注释）
  var ov = _reminderOverride(pet, 'nextCleanRemind', today);
  if (ov.hit) {
    if (!ov.due) return null;
    return _item({
      type: 'clean', icon: 'humid', petId: id, petName: name, group: resolved.group,
      urgent: ov.daysOverdue >= plan.days * CLEAN_URGENT_RATIO, daysOverdue: ov.daysOverdue,
      text: name + (ov.daysOverdue > 0 ? ' 该' + act + '了（逾期 ' + ov.daysOverdue + ' 天）' : ' 今天该' + act),
      hint: '你自己设的提醒 · ' + (act === '换水' ? '残饵和粪便是水质第一杀手' : '垫材潮了容易长霉'),
      periodDays: plan.days,
      action: act,
      recordType: plan.recordType
    });
  }

  var last = _dateOf(pet.lastClean);

  if (!last) {
    return _item({
      type: 'clean', icon: 'humid', petId: id, petName: name, group: resolved.group,
      neverRecorded: true, urgent: false, daysOverdue: null,
      text: name + ' 尚未记录' + act,
      hint: '记一笔就开始算：每 ' + plan.days + ' 天' + act + '一次',
      periodDays: plan.days,
      action: act,
      recordType: plan.recordType
    });
  }

  var elapsed = daysBetween(last, today);
  if (elapsed === null || elapsed < 0) return null;
  var overdue = elapsed - plan.days;
  if (overdue < 0) return null;

  var urgent = overdue >= plan.days * CLEAN_URGENT_RATIO;
  // 副行给「不做的后果」，不给「请勤快」—— 前者可执行，后者是道德劝导。
  var why = act === '换水' ? '残饵和粪便是水质第一杀手' : '垫材潮了容易长霉';
  return _item({
    type: 'clean', icon: 'humid', petId: id, petName: name, group: resolved.group,
    urgent: urgent, daysOverdue: overdue,
    text: name + ' 已 ' + elapsed + ' 天未' + act,
    hint: '每 ' + plan.days + ' 天' + act + '一次 · ' + why,
    periodDays: plan.days,
    elapsedDays: elapsed,
    action: act,
    recordType: plan.recordType
  });
}

// ────────────────────────── 连续拒食 ──────────────────────────
/**
 * 连续拒食告警。数据来源（后端算好后透出，不在前端重算）：
 *   pet.refuseStreak   最近连续 type='refuse' 的记录条数（遇到非拒食即中断）
 *   pet.lastMeal       上一次**真正进食**的日期（不含拒食记录）
 *   pet.weightDropPct  最近两次称重的下降百分比（正数=下降），无称重数据时为 null
 *
 * ★ 为什么 streak 要后端算：首页一次要拿全部宠物的汇总，前端逐只去翻记录就是 N+1；
 *   而且「连续」这件事必须按 recorded_at 排序后判定，前端拿到的列表可能已截断。
 */
function evaluateRefusal(pet, todayYmd) {
  if (!pet) return null;
  var today = todayYmd || ymd(new Date());

  // ★ 2026-11-27：冬化期间**不出拒食告警**。
  //   冬化本来就是主动停食，此时连续拒食是预期结果而不是异常信号。
  //   更重要的是它会和「冬化期不催喂」直接打架：首页一边把喂食条压掉，
  //   一边红字报「已连续 3 次拒食，先查温区」——用户看到的结论正好相反
  //   （一个说别喂，一个说它不肯吃是病）。冬化期真出事的表现是**掉秤过快**，
  //   那应该在冬化专题里按体重判，不借这条告警的壳。
  if (speciesCare.brumationState(pet.winterStart, pet.winterEnd, today).active) return null;

  // ★ 2026-11-27：蒙眼（发灰）期间也不报拒食。理由同冬化，但更短、更确定：
  //   蒙眼期蛇/守宫根本看不见也不想动，拒食是必然的。此时若同时把喂食条压掉、
  //   又红字报「已连续 3 次拒食，先查温区」，用户会以为它病了。
  //   判定复用 feeding-schedule.isShedPending（唯一实现，别在这里再解析一遍 stage）。
  if (feedingSchedule.isShedPending(pet, today)) return null;

  // ★ 2026-11-27：繁殖窗口内也不报拒食告警。
  //   发情期公蛇/守宫拒食是常态（忙着找对象，不是病了），把它报成「连续 3 次拒食，
  //   先查温区」会让用户在繁殖季反复折腾温度，反而干扰配种。
  //   ★ 与冬化的区别要记牢：冬化是「这条喂食提醒整个不出」，繁殖是「喂食照常催、
  //     只是别把拒食当病」。所以这里豁免告警，但**不豁免**喂食提醒（见 feeding-schedule._soften）。
  if (speciesCare.breedingState(pet.breedingStart, pet.breedingEnd, today).active) return null;

  var streak = _int(pet.refuseStreak);
  if (streak === null || streak < REFUSE_WATCH_STREAK) return null;

  var drop = typeof pet.weightDropPct === 'number' && isFinite(pet.weightDropPct)
    ? pet.weightDropPct : null;
  var hasDrop = drop !== null && drop >= WEIGHT_DROP_PCT;
  // 2 次且没有体重下降证据 ⇒ 不报（蜕皮前/季节性停食的正常表现）
  if (streak < REFUSE_ALERT_STREAK && !hasDrop) return null;

  var resolved = speciesCare.resolveCareGroup(pet);
  var id = _petId(pet);
  var name = _petName(pet);
  var sinceMeal = daysBetween(pet.lastMeal || pet.lastFeed, today);
  // ★ 红色判定：3 次，**或者** 2 次就掉秤。
  //   为什么不只是「3 次才红」：首页对报了拒食的宠物会压掉「该喂了」那条（见页面注释），
  //   如果这里判黄、被压掉的那条原本是红，结果就是「掉秤的那只反而显示得比没掉秤的轻」。
  //   体重下降是本类告警里最强的证据，它一旦出现就该红。
  var urgent = streak >= REFUSE_ALERT_STREAK || hasDrop;

  var parts = [];
  if (sinceMeal !== null && sinceMeal >= 0) parts.push('上次进食在 ' + sinceMeal + ' 天前');
  if (hasDrop) parts.push('体重降了 ' + Math.round(drop) + '%');
  // 副行的主体是「下一步查什么」，不是复述次数。拒食的排查顺序在行业里是固定的：
  // 先查温度 → 再看是否临近蜕皮 → 再考虑换饵 → 最后才是就医。
  parts.push('先查温区，别急着换饵');

  return _item({
    type: 'refusal', icon: 'warning', petId: id, petName: name, group: resolved.group,
    urgent: urgent, daysOverdue: null,
    text: name + ' 已连续 ' + streak + ' 次拒食',
    hint: parts.join(' · '),
    streak: streak,
    sinceLastMeal: sinceMeal,
    weightDropPct: drop
  });
}

// ────────────────────────── 孵化倒计时 ──────────────────────────
/**
 * 产蛋 → 出壳倒计时。可能一只宠物有多窝蛋（不同日期），故返回数组。
 *
 * 数据来源 pet.clutches = [{ id, laidDate, expectedHatchDate, eggCount }]
 *   · 有 expectedHatchDate ⇒ 以它为准（用户/后台填的永远优先）
 *   · 只有 laidDate ⇒ 用 species-care.getIncubationDays 补
 *   · 蚺类 getIncubationDays 返回 null ⇒ 直接跳过。**卵胎生没有孵化倒计时**，
 *     绝不落 other 的 60 天兜底（那是凭空的，比不提醒恶劣）
 */
function evaluateClutch(pet, todayYmd) {
  if (!pet) return null;
  var list = pet.clutches;
  if (!list || !list.length) return null;
  var today = todayYmd || ymd(new Date());

  var resolved = speciesCare.resolveCareGroup(pet);
  var incDays = speciesCare.getIncubationDays(resolved.group);

  var id = _petId(pet);
  var name = _petName(pet);
  var out = [];

  for (var i = 0; i < list.length; i++) {
    var c = list[i] || {};
    var laid = _dateOf(c.laidDate || c.laid_date);
    var expect = _dateOf(c.expectedHatchDate || c.expected_hatch_date);
    // ★ 用户/后台填了预产期就无条件采信，哪怕物种表说这只不该有蛋。
    //   「按名字推断生物学属性」这条铁律的方向是：**别替用户否决他自己填的事实**。
    //   蚺类（卵胎生）只有「没填预产期、要系统替他算」时才跳过 —— 那一步才是凭空外推。
    if (!expect) {
      if (incDays === null || !laid) continue;
      expect = _addDays(laid, incDays);
    }
    if (!expect) continue;

    var toHatch = daysBetween(today, expect); // 正数 = 还有几天；负数 = 已过预产期
    if (toHatch === null) continue;
    if (toHatch > HATCH_SOON_DAYS) continue;

    var eggs = _int(c.eggCount != null ? c.eggCount : c.egg_count);
    var overdue = -toHatch;
    var urgent = overdue > HATCH_OVERDUE_URGENT_DAYS;
    var eggTxt = eggs ? '共 ' + eggs + ' 枚 · ' : '';

    out.push(_item({
      type: 'clutch', icon: 'egg', petId: id, petName: name, group: resolved.group,
      urgent: urgent, daysOverdue: -toHatch,
      text: name + (overdue > 0
        ? ' 的蛋已过预产期 ' + overdue + ' 天'
        : (toHatch > 0 ? ' 的蛋预计 ' + toHatch + ' 天后出壳' : ' 的蛋今天可能出壳')),
      // 「别翻蛋」是新手最常见的错误动作（以为翻一下受热更均匀，实际是鸟类做法）
      hint: eggTxt + (overdue > HATCH_OVERDUE_URGENT_DAYS
        ? '别开箱，先查温湿度'
        : '别翻蛋，保持湿度稳定'),
      clutchId: c.id || null,
      expectedHatchDate: expect,
      daysToHatch: toHatch,
      eggCount: eggs
    }));
  }
  return out.length ? out : null;
}

// ────────────────────────── 冬化停食 / 复食 ──────────────────────────
/**
 * 冬化窗口上的四个动作点。
 *   phase='invalid' 起止填反 ⇒ 该配置**永不生效**，必须显式说，不能静默
 *   phase='pre'     临近冬化 ⇒ 该停食排空肠道（提前量来自 species-care.BRUMATION_PLAN.leadDays）
 *   phase='active'  冬化进行中**且没填结束日期** ⇒ 提示补齐
 *   phase='resume'  冬化结束 ⇒ 可以复食
 *
 * ★ 为什么 active 只在「缺 end」时才出（2026-11-27）：
 *   填了 end 的用户已经完整定义过窗口，中间每天报一次「冬化中」纯噪音 —— 这点原判断没错。
 *   但「只填 start 不填 end」的窗口是**无界**的：species-care.brumationState 会一直判 active，
 *   喂食提醒被永久压掉（这是本批新行为），用户还以为系统坏了、或者宠物被漏掉了。
 *   所以只在这个**有实际风险**的分支出提示，其余照旧不出。
 *   ★ 它标 neverRecorded=true 走 buildForUser 的「每类最多 1 条」限流，
 *     不会出现「养 8 只蛇一次弹 8 条『补结束日期』」。
 */
function evaluateBrumation(pet, todayYmd) {
  if (!pet) return null;
  var today = todayYmd || ymd(new Date());
  var resolved = speciesCare.resolveCareGroup(pet);
  var plan = speciesCare.getBrumationPlan(resolved.group);
  if (!plan) return null;

  var id = _petId(pet);
  var name = _petName(pet);
  var label = plan.label;
  var st = speciesCare.brumationState(pet.winterStart, pet.winterEnd, today);
  var start = _dateOf(pet.winterStart);
  var end = _dateOf(pet.winterEnd);

  // ⓪ 起止填反：跨年最容易犯（2026-12-01 ~ 2026-02-01，结束年份忘改成 2027）
  if (st.state === 'invalid') {
    return _item({
      type: 'brumation', icon: 'winter', petId: id, petName: name, group: resolved.group,
      urgent: false, daysOverdue: null, neverRecorded: true,
      text: name + ' 的' + label + '起止日期填反了',
      hint: '开始 ' + st.start + ' 晚于结束 ' + st.end + '，这段时间不会生效（跨年要把结束年份改到下一年）',
      phase: 'invalid',
      winterStart: st.start,
      winterEnd: st.end
    });
  }

  if (start) {
    var toStart = daysBetween(today, start); // 正数 = 还有几天
    if (toStart !== null && toStart >= 0 && toStart <= plan.leadDays) {
      return _item({
        type: 'brumation', icon: 'winter', petId: id, petName: name, group: resolved.group,
        // 只剩 1 天时才是「今天必须停」；提前两周就报红等于天天红
        urgent: toStart <= 1, daysOverdue: null,
        text: name + (toStart > 0 ? ' 还有 ' + toStart + ' 天' + label : ' 今天开始' + label) + '，该停食了',
        hint: '提前 ' + plan.leadDays + ' 天停食，肠道排空再降温',
        phase: 'pre',
        daysToStart: toStart,
        leadDays: plan.leadDays,
        winterStart: start
      });
    }
  }

  if (end) {
    var sinceEnd = daysBetween(end, today); // 正数 = 已结束几天
    if (sinceEnd !== null && sinceEnd >= 0 && sinceEnd <= BRUMATION_RESUME_WINDOW_DAYS) {
      return _item({
        type: 'brumation', icon: 'winter', petId: id, petName: name, group: resolved.group,
        urgent: false, daysOverdue: sinceEnd,
        text: name + ' ' + label + '结束，可以复食',
        hint: '第一顿给小号饵，别一次喂饱',
        phase: 'resume',
        daysSinceEnd: sinceEnd,
        winterEnd: end
      });
    }
  }

  // ⓪' 冬化中但没填结束日期 ⇒ 窗口无界、喂食提醒会一直被压掉
  if (st.active && !st.hasEnd) {
    return _item({
      type: 'brumation', icon: 'winter', petId: id, petName: name, group: resolved.group,
      urgent: false, daysOverdue: null, neverRecorded: true,
      text: name + ' 在' + label + '中（没填结束日期）',
      hint: '冬化期已暂停喂食提醒；补齐结束日期才会恢复，第一顿给小号饵',
      phase: 'active',
      daysInWindow: st.daysInWindow,
      winterStart: st.start
    });
  }

  return null;
}

// ────────────────────────── 汇总 ──────────────────────────

// 同一份列表里混了六类条目，必须有一层「类型严重度」才排得对。
//
// ★ 2026-11-26 踩到的真实反例：只按「逾期天数」排 ⇒ 「UVB 灯超期 35 天」排在
//   「连续 3 次拒食」前面。逾期天数衡量的是「拖了多久」，不是「有多要紧」——
//   灯晚换一个月和蛇连拒三次，显然后者更急。所以类型层必须压在逾期天数之上。
//
// 顺序理由：
//   refusal  身体已经出问题，且不可自愈         → 最前
//   feed     日常里最重要的一件事，用户每天都看 → 第二
//   brumation/clutch 有硬时间窗，错过就没了（冬化该停食、蛋该出壳）
//   uvb      设备类，晚几天不会立刻出事
//   clean    环境类，最后一档
var TYPE_RANK = {
  refusal: 0,
  feed: 1,
  brumation: 2,
  clutch: 3,
  uvb: 4,
  clean: 5
};

function _rank(type) {
  return TYPE_RANK[type] === undefined ? 9 : TYPE_RANK[type];
}

function _num(v) {
  return v === null || v === undefined ? -Infinity : v;
}

/**
 * 混排排序。五级键，全部有兜底，**不留 return 0 的分支**
 * （否则同组内顺序依赖后端返回顺序，看起来像「随机换位」）：
 *   ① 未记录垫后 —— 「没记录」不是「出问题」，永远排在真该做的后面
 *   ② 紧急优先
 *   ③ 类型严重度（见 TYPE_RANK）
 *   ④ 逾期多的优先
 *   ⑤ petId 字典序兜底
 *
 * ★ 为什么不再直接委托 feedingSchedule.compare：
 *   那个函数只有「紧急 → 逾期 → 未记录 → petId」四级，没有类型层，
 *   混排时会把设备提醒排到身体告警前面（就是上面那个反例）。
 *   本函数对**纯喂食列表**的输出与它逐条相同（同为 feed ⇒ 类型层恒等、不产生差异），
 *   所以首页喂食部分的排序行为没有变化。
 */
function compare(a, b) {
  var an = !!(a && a.neverRecorded);
  var bn = !!(b && b.neverRecorded);
  if (an !== bn) return an ? 1 : -1;

  var au = !!(a && a.urgent);
  var bu = !!(b && b.urgent);
  if (au !== bu) return au ? -1 : 1;

  var ra = _rank(a && a.type);
  var rb = _rank(b && b.type);
  if (ra !== rb) return ra - rb;

  var ao = _num(a && a.daysOverdue);
  var bo = _num(b && b.daysOverdue);
  if (ao !== bo) return bo - ao;

  var ai = String(a && a.petId != null ? a.petId : '');
  var bi = String(b && b.petId != null ? b.petId : '');
  if (ai !== bi) return ai < bi ? -1 : 1;

  // 同一只宠物的同类条目（例如同一天两窝蛋）：按 key 兜底，保证排序完全确定
  var ak = String(a && a.key != null ? a.key : '');
  var bk = String(b && b.key != null ? b.key : '');
  return ak < bk ? -1 : (ak > bk ? 1 : 0);
}

/**
 * 一只宠物的全部照护条目（不含喂食，喂食由调用方用 feeding-schedule 单独算）。
 * @returns {Array} 可能为空
 */
function evaluatePet(pet, todayYmd) {
  var out = [];
  var one = [evaluateUvb(pet, todayYmd)];
  var refusal = evaluateRefusal(pet, todayYmd);
  var brum = evaluateBrumation(pet, todayYmd);
  var clutches = evaluateClutch(pet, todayYmd);
  var clean = evaluateCleaning(pet, todayYmd);
  if (one[0]) out.push(one[0]);
  if (refusal) out.push(refusal);
  if (brum) out.push(brum);
  if (clutches) out = out.concat(clutches);
  if (clean) out.push(clean);
  return out;
}

/**
 * 一批宠物的照护条目，供首页直接消费。
 *
 * ★ 「从没记录过」的提示每类最多留 1 条（SETUP_MAX_PER_TYPE）。
 *   为什么不逐只都报：UVB 365 天、清洁 30 天，一个养 8 只龟的用户会一次看到 8 条
 *   「尚未记录换水」，把真正该做的「已 12 天未换水」挤到折叠区里。
 *   留 1 条的目的只是让用户知道「这个功能存在」，点进去记一笔之后就不再出现。
 *   这不是「隐藏问题」：从未记录 = 系统没有依据说它超期，只说明记录缺失。
 *
 * @param {Array} pets
 * @param {String} todayYmd
 * @returns {Array} 已排序
 */
function buildForUser(pets, todayYmd) {
  var list = Array.isArray(pets) ? pets : [];
  var today = todayYmd || ymd(new Date());
  var items = [];
  var setupCount = {};

  for (var i = 0; i < list.length; i++) {
    var got = evaluatePet(list[i], today);
    for (var j = 0; j < got.length; j++) {
      var it = got[j];
      if (it.neverRecorded) {
        var used = setupCount[it.type] || 0;
        if (used >= SETUP_MAX_PER_TYPE) continue;
        setupCount[it.type] = used + 1;
      }
      items.push(it);
    }
  }

  items.sort(compare);
  return items;
}

/** 按类型计数，供首页标题「N 项待办」与分类小标签用 */
function countByType(items) {
  var map = {};
  var arr = Array.isArray(items) ? items : [];
  for (var i = 0; i < arr.length; i++) {
    var t = arr[i] && arr[i].type;
    if (!t) continue;
    map[t] = (map[t] || 0) + 1;
  }
  return map;
}

module.exports = {
  UVB_URGENT_OVERDUE_DAYS: UVB_URGENT_OVERDUE_DAYS,
  CLEAN_URGENT_RATIO: CLEAN_URGENT_RATIO,
  REFUSE_ALERT_STREAK: REFUSE_ALERT_STREAK,
  REFUSE_WATCH_STREAK: REFUSE_WATCH_STREAK,
  WEIGHT_DROP_PCT: WEIGHT_DROP_PCT,
  HATCH_SOON_DAYS: HATCH_SOON_DAYS,
  HATCH_OVERDUE_URGENT_DAYS: HATCH_OVERDUE_URGENT_DAYS,
  BRUMATION_RESUME_WINDOW_DAYS: BRUMATION_RESUME_WINDOW_DAYS,
  SETUP_MAX_PER_TYPE: SETUP_MAX_PER_TYPE,
  TYPE_RANK: TYPE_RANK,
  evaluateUvb: evaluateUvb,
  evaluateCleaning: evaluateCleaning,
  evaluateRefusal: evaluateRefusal,
  evaluateClutch: evaluateClutch,
  evaluateBrumation: evaluateBrumation,
  evaluatePet: evaluatePet,
  buildForUser: buildForUser,
  countByType: countByType,
  compare: compare
};
