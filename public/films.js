// A poster remains a usable link until the visitor requests embedded playback.
(() => {
  let active;
  function restore() {
    if (!active) return;
    const {frame, poster} = active;
    frame.replaceWith(poster);
    active = null;
  }
  for (const poster of document.querySelectorAll('[data-film]')) {
    function play(event) {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      if (active?.poster === poster) return active.frame.focus();
      restore();
      document.querySelectorAll('audio').forEach(audio => audio.pause());
      const frame = document.createElement('iframe');
      frame.className = 'film-frame';
      frame.title = poster.getAttribute('aria-label');
      frame.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
      frame.allowFullscreen = true;
      frame.referrerPolicy = 'strict-origin-when-cross-origin';
      frame.src = 'https://www.youtube.com/embed/' + poster.dataset.film +
        '?autoplay=1&playsinline=1&rel=0&origin=' + encodeURIComponent(location.origin);
      poster.replaceWith(frame);
      active = {poster, frame};
      frame.focus({preventScroll:true});
    }
    poster.addEventListener('click', play);
    poster.parentElement.querySelector('[data-play]')?.addEventListener('click', play);
  }
  document.querySelectorAll('audio').forEach(audio => audio.addEventListener('play', restore));
})();
