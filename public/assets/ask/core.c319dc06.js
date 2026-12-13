/* Pointer router: asks every tool to read the query and keeps the best answer.
   Each tool returns null or an answer with a score from 0 to 1; the others with a
   score become "Did you mean" alternatives. Tools added in later stages register here.
   Loaded by the page as window.PointerCore and by the unit tests through require(). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    // asset names carry a content hash (tools/rev.js)
    var fs = require('fs'), path = require('path');
    var load = function (n) { return require(path.join(__dirname, fs.readdirSync(__dirname).find(function (f) { return new RegExp('^' + n + '(\\.[0-9a-f]{8})?\\.js$').test(f); }))); };
    module.exports = factory(load('time'), load('money'), load('calc'), load('extras'));
  } else root.PointerCore = factory(root.PointerTime, root.PointerMoney, root.PointerCalc, root.PointerExtras);
})(this, function (Time, Money, Calc, Extras) {
  'use strict';

  var TOOLS = [Time.answer, Time.weekAnswer, Money.answer, Calc.units, Calc.calc, Calc.tip, Calc.gst,
    withToday(Calc.dates), withToday(Extras.holidays), Extras.trains, Extras.weather, Extras.numbers, Extras.sizes, Extras.paper];
  // Date tools count days from today in the home city.
  function withToday(tool) { return function (q, ctx) { var c = Object.create(ctx); c.today = Time.parts(ctx.home, ctx.now); return tool(q, c); }; }

  function run(q, ctx) {
    q = String(q || '').trim();
    if (!q) return { best: null, alts: [] };
    var found = [];
    TOOLS.forEach(function (tool) {
      var a;
      try { a = tool(q, ctx); } catch (e) { a = null; }
      if (a) found = found.concat(Array.isArray(a) ? a : [a]);
    });
    found.sort(function (x, y) { return y.score - x.score; });
    return { best: found[0] || null, alts: found.slice(1, 4) };
  }

  function register(tool) { TOOLS.push(tool); }

  return { run: run, register: register };
});
