(() => {
  const reader = document.querySelector('#score-reader');
  if (!reader?.showModal) return;
  const pages = [...document.querySelectorAll('.score-grid a')];
  const stage = reader.querySelector('.score-stage');
  const image = new Image();
  const zoom = reader.querySelector('[data-zoom]');
  const save = reader.querySelector('a');
  let current = 0;

  function setZoom(on) {
    stage.classList.toggle('zoom', on);
    zoom.textContent = on ? 'Fit' : 'Zoom';
    zoom.setAttribute('aria-pressed', String(on));
    stage.scrollTo(0, 0);
  }

  function show(index) {
    current = (index + pages.length) % pages.length;
    const page = pages[current];
    image.src = page.firstElementChild.src;
    image.alt = page.firstElementChild.alt;
    stage.replaceChildren(image);
    save.href = page.href;
    reader.querySelector('span').textContent = (current + 1) + ' / ' + pages.length;
    setZoom(false);
  }

  pages.forEach((page, index) => {
    page.setAttribute('aria-haspopup', 'dialog');
    page.addEventListener('click', event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      show(index);
      reader.showModal();
    });
  });
  reader.querySelector('[data-prev]').onclick = () => show(current - 1);
  reader.querySelector('[data-next]').onclick = () => show(current + 1);
  reader.querySelector('[data-close]').onclick = () => reader.close();
  zoom.onclick = image.onclick = () => setZoom(!stage.classList.contains('zoom'));
  reader.addEventListener('keydown', event => {
    if (stage.classList.contains('zoom') && event.target === stage) return;
    if (['ArrowLeft', 'ArrowRight'].includes(event.key)) {
      event.preventDefault();
      show(current + (event.key === 'ArrowLeft' ? -1 : 1));
    }
  });
})();
