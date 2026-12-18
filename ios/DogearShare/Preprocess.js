// Safari runs this before the Share sheet opens, so Dogear gets the page's real title and any
// text you had selected (it reads only; nothing on the page changes).
var DogearPreprocess = function () {};
DogearPreprocess.prototype = {
  run: function (args) {
    var sel = '';
    try { sel = String(window.getSelection ? window.getSelection() : '').trim().slice(0, 20000); } catch (e) {}
    var meta = document.querySelector('meta[property="og:title"]');
    args.completionFunction({
      url: document.URL,
      title: (document.title || (meta && meta.content) || '').trim().slice(0, 300),
      selection: sel,
    });
  },
};
var ExtensionPreprocessingJS = new DogearPreprocess();
