/*
 * Makes Sports Score widgets as tall as what they show. Include it once or more,
 * before or after the iframes. A widget reports its height; only an iframe marked
 * data-sportsscore is resized, and only by the page of its own address inside it.
 */
(function () {
  'use strict';
  var MIN = 50;
  var MAX = 5000;

  function widgets() {
    return document.querySelectorAll('iframe[data-sportsscore]');
  }

  function originOf(frame) {
    var link = document.createElement('a');
    link.href = frame.src;
    return link.protocol + '//' + link.host;
  }

  window.addEventListener('message', function (event) {
    var data = event.data;
    if (!event.source || !data || data.type !== 'sportsscore:height') return;
    if (typeof data.height !== 'number' || !isFinite(data.height)) return;
    var height = Math.min(MAX, Math.max(MIN, Math.ceil(data.height)));
    var frames = widgets();
    for (var i = 0; i < frames.length; i++) {
      if (frames[i].contentWindow === event.source && originOf(frames[i]) === event.origin) {
        frames[i].style.height = height + 'px';
      }
    }
  });

  // Widgets that loaded before this script have already reported: ask them again.
  var frames = widgets();
  for (var i = 0; i < frames.length; i++) {
    if (frames[i].contentWindow) {
      frames[i].contentWindow.postMessage({ type: 'sportsscore:measure' }, '*');
    }
  }
})();
