#!/usr/bin/env node
// demo/care-schedule-demo.js
//
// 用纯 Node 跑一遍照护提醒判定，不需要小程序环境、不需要数据库。
//
//   node demo/care-schedule-demo.js
//
// 三个模块（species-care / feeding-schedule / care-schedule）都是纯函数，
// 不碰 wx.*、不读 storage、不发请求 —— 这是刻意的：判定逻辑能脱离端侧单测，
// 才能做到「一套逻辑同时喂微信 / 抖音 / 支付宝三个小程序」。

'use strict';

var path = require('path');
var U = path.join(__dirname, '..', 'src', 'utils');

var speciesCare = require(path.join(U, 'species-care.js'));
var feeding = require(path.join(U, 'feeding-schedule.js'));
var care = require(path.join(U, 'care-schedule.js'));

// ★ 固定「今天」，否则 demo 的输出会随运行日期漂移
var TODAY = '2026-11-29';

function back(n) { return shift(TODAY, -n); }
function ahead(n) { return shift(TODAY, n); }
function shift(ymdStr, delta) {
  var t = new Date(ymdStr + 'T00:00:00Z').getTime();
  return new Date(t + delta * 86400000).toISOString().slice(0, 10);
}

// ────────────────────── 构造样本宠物 ──────────────────────
// 覆盖：UVB 适用/不适用、清洁逾期未逾期、拒食 2/3 次、冬化期互斥、孵化倒计时
var pets = [
  {
    id: 1, name: '豹纹一号',
    species_category: 'lizard', species_subcategory: 'gecko',
    lastClean: back(65),            // 逾期 35 天 > 周期 30 天 ⇒ 转红
    lastUvbChange: back(20),
    lastFeed: back(5),
    refuseStreak: 0
  },
  {
    id: 2, name: '玉米二号',
    species_category: 'snake', species_subcategory: 'colubrid',
    lastClean: back(3),
    lastFeed: back(9),
    refuseStreak: 3,                // 连续拒食 3 次 ⇒ 无条件告警
    lastMeal: back(25),
    weightDropPct: 1               // 掉秤不到 5%，但次数到了阈值
  },
  {
    id: 3, name: '王蛇三号',
    species_category: 'snake', species_subcategory: 'colubrid',
    lastClean: back(3),
    lastFeed: back(6),
    refuseStreak: 2,                // 2 次：只有掉秤 ≥5% 才提
    lastMeal: back(12),
    weightDropPct: 7
  },
  {
    id: 4, name: '水龟四号',
    species_category: 'turtle', species_subcategory: 'aquatic',
    lastClean: back(10),            // 水龟的清洁记录叫「换水」
    lastFeed: back(2),
    refuseStreak: 0
  },
  {
    id: 5, name: '球蟒五号',
    species_category: 'snake', species_subcategory: 'python',
    winterStart: back(10),          // 冬化进行中 ⇒ 拒食不报（互斥规则）
    winterEnd: ahead(20),
    refuseStreak: 4,
    lastMeal: back(30),
    weightDropPct: 2,
    lastFeed: back(30)
  },
  {
    id: 6, name: '睫角六号',
    species_category: 'lizard', species_subcategory: 'gecko',
    lastClean: back(2),
    lastFeed: back(4),
    refuseStreak: 0,
    clutches: [
      { id: 11, laidDate: back(75), eggCount: 2, expectedHatchDate: ahead(5) },  // 5 天后出壳
      { id: 12, laidDate: back(95), eggCount: 2, expectedHatchDate: back(12) }   // 过预产期 12 天 ⇒ 转红
    ]
  },
  {
    id: 7, name: '捕鸟蛛七号',
    species_category: 'arachnid', species_subcategory: 'tarantula',
    lastClean: back(95),            // 90 天一个周期，逾 95 天
    lastFeed: back(10),
    refuseStreak: 0
  }
];

// ────────────────────── 输出 ──────────────────────

var line = '─'.repeat(74);

console.log('');
console.log('照护提醒判定演示   今天 = ' + TODAY);
console.log(line);

pets.forEach(function (pet) {
  var resolved = speciesCare.resolveCareGroup(pet);
  var clean = speciesCare.getCleaningPlan(resolved.group);
  var uvb = speciesCare.getUvbPlan(resolved.group);
  var items = care.evaluatePet(pet, TODAY);

  console.log('');
  console.log('[' + pet.id + '] ' + pet.name
    + '   分组=' + resolved.group + '（' + (speciesCare.GROUP_NAMES[resolved.group] || '?') + '）'
    + '   来源=' + resolved.source);
  console.log('    清洁周期 ' + clean.days + ' 天 · 记录名「' + clean.action + '」'
    + '   UVB ' + (uvb ? ('适用，' + uvb.days + ' 天寿命') : '不适用（该大类不需要）'));

  if (!items.length) {
    console.log('    → 无待办');
    return;
  }
  items.forEach(function (it) {
    console.log('    ' + (it.urgent ? '[红]' : '[提示]')
      + ' ' + pad(it.type, 10)
      + ' ' + it.text);
    if (it.hint) console.log('           ' + pad('', 10) + '  ↳ ' + it.hint);
  });
});

// ────────────────────── 汇总（首页直接消费的形态） ──────────────────────

var all = care.buildForUser(pets, TODAY);
var counts = care.countByType(all);

console.log('');
console.log(line);
console.log('buildForUser() 汇总：共 ' + all.length + ' 条，已排序（红在前、逾期久的在前）');
console.log('按类型计数：' + JSON.stringify(counts));
console.log('');
all.forEach(function (it, i) {
  console.log('  ' + String(i + 1).padStart(2, ' ')
    + '. ' + pad(it.type, 10)
    + ' ' + (it.urgent ? '红' : '  ')
    + ' overdue=' + pad(String(it.daysOverdue), 5)
    + ' ' + it.petName + ' — ' + it.text);
});

// ────────────────────── 回归断言 ──────────────────────
// 演示之外顺手验四条最容易写错的产品边界，任何一条不成立就非 0 退出。

var fails = [];
var total = 0;
function expect(cond, msg) { total++; if (!cond) fails.push(msg); }

function typesOf(petId) {
  return all.filter(function (it) { return it.petId === petId; }).map(function (it) { return it.type; });
}

// ① 蛇类整族不该出现 UVB 条目
expect(typesOf(2).indexOf('uvb') === -1, '蛇类不应产生 UVB 提醒');
expect(typesOf(7).indexOf('uvb') === -1, '蛛形类不应产生 UVB 提醒');

// ② 冬化期间不报连续拒食（否则与「冬化不催喂」结论相反）
expect(typesOf(5).indexOf('refusal') === -1, '冬化期不应报连续拒食');

// ③ 同是拒食 3 次与 2 次：三次必报，两次要有掉秤证据
//    ★ type 常量是 'refusal'，不是 'refuse' —— 按名字推断类型是这类断言最常见的假绿来源
expect(typesOf(2).indexOf('refusal') !== -1, '连续拒食 3 次应告警');
expect(typesOf(3).indexOf('refusal') !== -1, '连续拒食 2 次且掉秤 7% 应告警');

// ④ 清洁逾期的红/提示分档看「逾期 ≥ 一个周期」，不是看「距上次记录多少天」：
//    65 天 - 30 天周期 = 逾期 35 天 ≥ 30 ⇒ 转红
var clean1 = all.filter(function (it) { return it.petId === 1 && it.type === 'clean'; })[0];
expect(!!clean1 && clean1.urgent === true, '豹纹逾期 35 天（≥一个周期）应转红');
expect(!!clean1 && clean1.daysOverdue === 35, 'daysOverdue 应记为 35（超出周期的天数）');

// ⑤ 孵化：过预产期 12 天（> 10）应转红
var hatch = all.filter(function (it) { return it.type === 'clutch' && it.urgent; });
expect(hatch.length >= 1, '过预产期 12 天应转红');

// ⑥ 「从未记录」每类最多留 1 条，避免一屏 8 条「尚未记录换水」淹没真待办
//    ★ SETUP_MAX_PER_TYPE 是个数字（=1），不是 { type: max } 映射表
var neverCount = {};
all.forEach(function (it) { if (it.neverRecorded) neverCount[it.type] = (neverCount[it.type] || 0) + 1; });
Object.keys(neverCount).forEach(function (t) {
  expect(neverCount[t] <= care.SETUP_MAX_PER_TYPE,
    '「从未记录」类 ' + t + ' 有 ' + neverCount[t] + ' 条，超过上限 ' + care.SETUP_MAX_PER_TYPE);
});

console.log('');
console.log(line);
if (fails.length) {
  console.log('回归断言失败 ' + fails.length + '/' + total + ' 条：');
  fails.forEach(function (m) { console.log('  ✗ ' + m); });
  process.exit(1);
} else {
  console.log('回归断言 ' + total + '/' + total + ' 通过');
}

function pad(s, n) {
  s = String(s == null ? '' : s);
  while (s.length < n) s += ' ';
  return s;
}
