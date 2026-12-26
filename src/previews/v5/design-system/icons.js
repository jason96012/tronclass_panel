const icons = {
 brand:'M4 7h16M7 11h10m-5-4v13m0 0 3-3', sidebar:'M3 5h18v14H3zM9 5v14m7-10-3 3 3 3', menu:'M4 6h16M4 12h16M4 18h16',
 home:'M3 10l9-7 9 7v10h-6v-6H9v6H3z', pulse:'M2 12h5l3-7 4 14 3-7h5', users:'M16 21v-2a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v2m17 0v-2a4 4 0 0 0-3-4M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8m7-8a4 4 0 0 1 0 8',
 calendar:'M3 5h18v16H3zM3 10h18M8 3v4m8-4v4', folder:'M3 6h6l2 2h10v12H3z', gear:'M3 7h18M3 17h18M8 4v6m8 4v6',
 sun:'M12 3v2m0 14v2M3 12h2m14 0h2M5.6 5.6 7 7m10 10 1.4 1.4m0-12.8L17 7M7 17l-1.4 1.4M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
 moon:'M20.9 13.3A9 9 0 0 1 10.7 3.1 9 9 0 1 0 20.9 13.3Z', close:'m6 6 12 12M18 6 6 18', more:'M5 12h.1m6.9 0h.1m6.9 0h.1',
 book:'M4 5h15v15H4zM8 9h7m-7 4h7', arrow:'M7 17 17 7M7 7h10v10', school:'m2 10 10-5 10 5-10 5zM6 12v5q6 5 12 0v-5',
 check:'m5 12 4 4L19 6', alert:'M12 8v5m0 3h.01M12 3l10 18H2z', inbox:'M4 4h16l2 16H2zm-1 10h6l1 3h4l1-3h6'
};

export function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const attributes = {
    viewBox:'0 0 24 24', fill:'none', stroke:'currentColor',
    'stroke-width':'1.7', 'stroke-linecap':'round', 'stroke-linejoin':'round',
    'aria-hidden':'true'
  };
  for (const [key, value] of Object.entries(attributes)) svg.setAttribute(key, value);
  const path = document.createElementNS(ns, 'path');
  if (Object.hasOwn(icons, name)) path.setAttribute('d', icons[name]);
  svg.append(path);
  return svg;
}
