// utils/theme-behavior.js —— 桩（stub）
//
// 背景：真实的 Page 包装器只给「页面」注入 themeClass，组件拿不到，
// 所以组件里的图标在暗色主题下永远是亮色版。这个 Behavior 就是给组件补一条
// 拿到 themeClass 的通道。
//
// 展示仓库不带主题模块，这里退化为「恒为空串」——组件照常编译、照常渲染，
// 只是不做亮/暗切换。接入方式见 README「组件用法」。

var themeClass = '';

module.exports = Behavior({
  data: {
    themeClass: ''
  },
  lifetimes: {
    attached: function () {
      this.syncThemeClass();
    }
  },
  pageLifetimes: {
    show: function () {
      this.syncThemeClass();
    }
  },
  methods: {
    syncThemeClass: function () {
      // ★ 换成你自己的主题读取（例如 wx.getStorageSync('theme')）
      var tp = themeClass;
      if (tp !== this.data.themeClass) this.setData({ themeClass: tp });
    }
  }
});
