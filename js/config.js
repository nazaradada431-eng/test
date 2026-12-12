// Вибір карти: ?map=grid — умовна громада; за замовчуванням — Вінниця (OSM)
window.SP_MAP = new URLSearchParams(location.search).get('map') === 'grid' ? 'grid' : 'vin';
window.SP_DATA = window.SP_MAP === 'grid' ? window.SP_DATA_GRID : window.SP_DATA_VIN;
// Вкладки «Симуляція» і «Дослідження» приховано; показати: ?full=1
window.SP_FULL = new URLSearchParams(location.search).has('full');
