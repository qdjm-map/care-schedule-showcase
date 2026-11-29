/**
 * 照护记录组件（2026-11-26）
 *
 * 为什么要单独一个组件：
 *   11-26 把首页提醒从「仅待喂食」扩成 6 类后，UVB 与清洁/换水这两类**只有判定没有入口**——
 *   提醒永远显示「尚未记录清理」，用户点遍全站也找不到记一笔的地方。
 *   这与「算出来没渲染 ＝ 没做」同族：提醒出来了但没法消除，等于每天报同一条假警报。
 *
 * 设计红线：
 *   1) 周期与动作名**不在这里写死**：全部走 species-care 的 getCleaningPlan / getUvbPlan。
 *      水龟是「换水」(recordType=water)、陆龟是「清理」(recordType=clean)，
 *      在这里按中文字符串猜 recordType 迟早猜错，而猜错的表现是「记了但统计不到」。
 *   2) 是否到期**不复算一遍**：直接借 care-schedule.evaluateCleaning / evaluateUvb
 *      的判定结果（urgent / neverRecorded）。阈值只在一处，改阈值不会出现「首页红了这页没红」。
 *   3) 不适用就整块不渲染：UVB 对蛇类/蛛形类 getUvbPlan 返回 null ⇒ 按钮和统计格都不出现。
 *      给一条球蟒一个「更换 UVB 灯」按钮，比不给更糟——它会被人当成待办点掉。
 *
 * ★ recorded_at 一律用「用户选中的日期 + 本地 12:00」转 ISO，不用 new Date().toISOString()：
 *   本地 12:00 → UTC 04:00 仍同日，日期不会漂；而已有数据全是 UTC ISO，
 *   保持格式统一比偷偷换成 'YYYY-MM-DD HH:mm:ss' 安全（iOS 不认空格分隔的日期串）。
 */
var petService = require('../../utils/pet-service');
var speciesCare = require('../../utils/species-care');
var careSchedule = require('../../utils/care-schedule');
var feedingSchedule = require('../../utils/feeding-schedule');

var daysBetween = feedingSchedule.daysBetween;

// 本组件管的 type。与后端 GET /pets/:id/records 的多值查询、GET /pets 的富化块口径一致。
var CARE_TYPES = ['clean', 'water', 'uvb_replace'];

function pad2(n) { return (n < 10 ? '0' : '') + n; }

function todayYmd() {
  var d = new Date();
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}

/** 展示用：把 created_at（ISO 或本地串）拆成 日期 / 时分 */
function fmtDt(v) {
  if (!v) return { date: '', time: '' };
  var d = new Date(v);
  if (isNaN(d.getTime())) {
    var sp = String(v).split(' ');
    return { date: sp[0] || '', time: (sp[1] || '').slice(0, 5) };
  }
  return {
    date: d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()),
    time: pad2(d.getHours()) + ':' + pad2(d.getMinutes())
  };
}

/** 'YYYY-MM-DD' → 该日本地 12:00 的 ISO（日期不漂，理由见文件头） */
function noonIso(ymd) {
  var p = String(ymd || '').split('-');
  if (p.length !== 3) return new Date().toISOString();
  var y = parseInt(p[0], 10), m = parseInt(p[1], 10), d = parseInt(p[2], 10);
  if (!y || !m || !d) return new Date().toISOString();
  return new Date(y, m - 1, d, 12, 0, 0).toISOString();
}

/**
 * 取某 type 集合里最近一条的日期（字符串比较即可：两种格式都以 YYYY-MM-DD 开头）。
 * 不用 created_at 排序结果的第一条：调用方传进来的已经是 DESC，但这里不依赖顺序更安全。
 */
function latestDate(rows, types) {
  var best = '';
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    if (types.indexOf(r.type) < 0) continue;
    var dt = fmtDt(r.recorded_at || r.created_at).date;
    if (dt && dt > best) best = dt;
  }
  return best;
}

Component({
  behaviors: [require('../../utils/theme-behavior.js')],

  properties: {
    petId: { type: String, value: '' },
    // 只要物种名：resolveCareGroup 靠它（species_key 缺失时走名称规则）。
    // 组件自己再拉一次宠物详情会多一次往返，而调用方（pet-home）手上就有。
    species: { type: String, value: '' }
  },

  data: {
    // 物种派生的动作名与周期
    careGroup: '',
    cleanPlan: { days: 30, action: '清理', label: '清理饲养环境', recordType: 'clean' },
    uvbPlan: null,

    // 统计（null = 没有记录；0 是合法值，不能拿 !x 判断）
    cleanDays: null,
    uvbDays: null,
    cleanOverdue: false,
    uvbOverdue: false,

    logs: [],
    todayYmd: '',

    showAdd: false,
    addType: 'clean',
    addTitle: '',
    addForm: { date: '', note: '' },
    delVisible: false,
    delTitle: '',
    delPendingId: ''
  },

  lifetimes: {
    attached: function () {
      this.setData({ todayYmd: todayYmd() });
      // ★ 2026-11-27 删掉 this._refresh()：这个方法**从来没定义过**（全项目 grep 只有这一处调用）。
      //   微信端把组件生命周期里的异常静默吞掉，抖音端直接抛到 app.onError
      //   （TypeError: this._refresh is not a function）⇒ 照护卡片整块不渲染。
      //   也不需要它：petId/species 由下面的 observers 负责，_loadLogs 对空 petId 直接 return。
    }
  },

  observers: {
    'petId, species': function (id, species) {
      if (!id) return;
      // species 可能比 petId 晚到（pet-home 是先有 id 再有 pet 详情），
      // 任一变化都重算：周期跟着物种变，只重拉记录会留着旧的 action 名。
      this._applySpecies(species);
      this._loadLogs();
    }
  },

  methods: {
    _applySpecies: function (species) {
      var resolved = speciesCare.resolveCareGroup({ species: species || '' });
      var clean = speciesCare.getCleaningPlan(resolved.group);
      var uvb = speciesCare.getUvbPlan(resolved.group);
      this.setData({
        careGroup: resolved.group,
        cleanPlan: clean,
        uvbPlan: uvb || null
      });
    },

    _loadLogs: function () {
      var petId = this.properties.petId;
      if (!petId) return;
      var self = this;
      // 三类一次取（后端 type=a,b 支持；三次请求会各拿各的 LIMIT 50，混排条数不对）
      petService.getPetRecords(petId, CARE_TYPES).then(function (res) {
        var rows = (res && res.data) || [];
        self._applyRows(rows);
      }).catch(function (e) {
        console.error('[API]', e);
      });
    },

    _applyRows: function (rows) {
      var today = this.data.todayYmd || todayYmd();

      // type → 展示名：clean 的名字跟物种走（水龟记的是 water，但要说「换水」）
      function labelOf(type) {
        if (type === 'uvb_replace') return '更换 UVB 灯';
        if (type === 'water') return '换水';
        if (type === 'clean') return '清洁';
        return type || '';
      }

      var logs = [];
      for (var i = 0; i < rows.length; i++) {
        var r = rows[i];
        if (CARE_TYPES.indexOf(r.type) < 0) continue;
        var dt = fmtDt(r.recorded_at || r.created_at);
        logs.push({
          id: r.id,
          type: r.type,
          label: labelOf(r.type),
          note: r.note || '',
          date: dt.date,
          time: dt.time,
          // 时间线圆点：换灯=次要色（维护类），清洁/换水=主色（日常类）。
          // ★ type 用常量比，不用 label 比中文 —— label 是按物种派生的展示名。
          dotClass: r.type === 'uvb_replace' ? 'rec-dot-down' : 'rec-dot-up'
        });
      }
      // 按日期倒序（同日后端已是 DESC，这里只保证跨格式混排也单调）
      logs.sort(function (a, b) { return a.date === b.date ? 0 : (a.date < b.date ? 1 : -1); });

      var lastClean = latestDate(rows, ['clean', 'water']);
      var lastUvb = latestDate(rows, ['uvb_replace']);

      // 判定借 care-schedule，不在这里复算阈值
      var pseudo = {
        id: this.properties.petId,
        name: '',
        species: this.properties.species,
        lastClean: lastClean ? { date: lastClean } : null,
        lastUvbChange: lastUvb ? { date: lastUvb } : null
      };
      var cEval = careSchedule.evaluateCleaning(pseudo, today);
      var uEval = careSchedule.evaluateUvb(pseudo, today);

      var cleanDays = lastClean ? daysBetween(lastClean, today) : null;
      var uvbDays = lastUvb ? daysBetween(lastUvb, today) : null;

      this.setData({
        logs: logs,
        cleanDays: cleanDays === null || cleanDays < 0 ? null : cleanDays,
        uvbDays: uvbDays === null || uvbDays < 0 ? null : uvbDays,
        // urgent 只在「确实到期」时由 evaluate* 给出；未到期返回 null ⇒ false
        cleanOverdue: !!(cEval && cEval.urgent),
        uvbOverdue: !!(uEval && uEval.urgent)
      });
    },

    _openAdd: function (type) {
      var title = type === 'uvb_replace' ? '记录更换 UVB 灯' : ('记录' + this.data.cleanPlan.action);
      this.setData({
        showAdd: true,
        addType: type,
        addTitle: title,
        addForm: { date: this.data.todayYmd || todayYmd(), note: '' }
      });
    },

    // 用 data-type 而不是两个方法：模板里 wx:if 之外的按钮共用一套逻辑，改文案只改一处
    onAddClean: function () { this._openAdd(this.data.cleanPlan.recordType || 'clean'); },
    onAddUvb: function () { this._openAdd('uvb_replace'); },

    onCloseAdd: function () { this.setData({ showAdd: false }); },

    onDateChange: function (e) { this.setData({ 'addForm.date': e.detail.value }); },

    onNoteInput: function (e) { this.setData({ 'addForm.note': e.detail.value }); },

    onSave: function () {
      var petId = this.properties.petId;
      var form = this.data.addForm;
      var type = this.data.addType;
      if (!petId) return;
      if (!form.date) { wx.showToast({ title: '请选择日期', icon: 'none' }); return; }
      var self = this;
      petService.addPetRecord(petId, {
        type: type,
        note: form.note || '',
        recorded_at: noonIso(form.date)
      }).then(function () {
        wx.showToast({ title: '记录成功', icon: 'success' });
        self.setData({ showAdd: false });
        self._loadLogs();
      }).catch(function (e) {
        console.error('[API]', e);
        wx.showToast({ title: '保存失败，请稍后重试', icon: 'none' });
      });
    },

    onDelete: function (e) {
      var id = e.currentTarget.dataset.id;
      if (!id) return;
      this.setData({ delPendingId: id, delTitle: '删除这条照护记录？', delVisible: true });
    },

    onDelConfirm: function () {
      var petId = this.properties.petId;
      var id = this.data.delPendingId;
      if (!petId || !id) { this.setData({ delVisible: false }); return; }
      var self = this;
      this.setData({ delVisible: false, delPendingId: '' });
      petService.deletePetRecord(petId, id).then(function () {
        wx.showToast({ title: '已删除', icon: 'success' });
        self._loadLogs();
      }).catch(function (e) {
        console.error('[删除照护记录失败]', e);
        wx.showToast({ title: '删除失败，请稍后重试', icon: 'none' });
      });
    },

    onDelCancel: function () { this.setData({ delVisible: false, delPendingId: '' }); },

    noop: function () {},

    /** 供页面调用：记录刚变过（例如别处删了），刷新一次 */
    reload: function () { this._loadLogs(); }
  }
});
