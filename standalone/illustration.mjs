// Original landscape prints for the two starter journals. Plain SVG, no scripts or remote assets.
const prints = {
  river: ["#ece8d7", "#edd6ad", "#becccc", "#87a5a1", "#42716e", "#133f40", "#d97749"],
  town: ["#efdfc1", "#e99f6f", "#c69578", "#ac755b", "#664b42", "#372d33", "#f2cc83"],
  coast: ["#dcebed", "#f2e4c7", "#87b5c3", "#4b899f", "#23617a", "#16354c", "#e07e57"],
  forest: ["#e3e2cd", "#f2e6c1", "#aeb69b", "#799983", "#456757", "#1c3a32", "#dc8f48"],
  autumn: ["#f9eaca", "#efcf94", "#e5b979", "#ca8154", "#a04d37", "#4f3937", "#d55b32"],
};

export function illustration(kind) {
  const [sky, haze, far, near, water, ink, sun] = prints[kind];
  let seed = 439;
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  function ridge(y, h, shift, color) {
    const points = [];
    for (let x = -10; x <= 1220; x += 6) {
      const z = x / 112 + shift;
      const peak = Math.sin(z) * 0.62 + Math.sin(2.7 * z) * 0.22 + Math.sin(6.4 * z) * 0.09;
      points.push(x + "," + Math.round(y + peak * h + random() * 9));
    }
    return '<polygon fill="' + color + '" points="-10,600 ' + points.join(" ") + ' 1220,600"/>';
  }
  const light = kind === "coast" ? 379 : 796;
  let shapes = '<circle cx="' + light + '" cy="223" r="51" fill="' + sun + '"/>';
  shapes += ridge(266, 74, 8, far) + ridge(306, 82, 3.8, near);
  shapes += '<path fill="url(#sea)" d="M0 338h1200v262H0z"/>';
  for (let i = 0; i < 115; i++) {
    const x = i < 40 ? light + (random() - 0.5) * 168 : random() * 1200;
    shapes += '<path stroke="' + (i < 40 ? haze : sky) + '" stroke-opacity=".45" stroke-width="2" d="M' +
      Math.round(x) + " " + Math.round(346 + random() * 234) + "h" + Math.round(12 + random() * 70) + '"/>';
  }
  if (kind === "river") {
    shapes += '<g transform="translate(136 110) scale(.61)"><path fill="' + ink + '" d="M415 440q95 18 198 -3l-25 25H450zM472 441l15-25h68l15 25zM512 414V272h4v142z"/>' +
      '<path fill="#fff4d8" d="M508 284q-10 75-81 127l81-6zM521 314l4 90 64 4z"/></g>' +
      '<path fill="' + ink + '" d="M0 253Q65 303 118 305T353 365L0 377zM1200 290Q1025 376 901 381L1200 405z"/>';
  } else if (kind === "coast") {
    shapes += '<path fill="' + ink + '" d="M1200 255L998 322 907 306 807 314 759 351 611 404 1200 415z"/>' +
      '<path fill="#f8f0dd" d="M828 325l15-163h52l17 163z"/><path fill="' + sun + '" d="M827 160l42-36 43 36zM837 215h63l4 41h-71z"/>' +
      '<path fill="' + ink + '" d="M837 156h62v32h-62zM858 272h16v21h-16z"/><path fill="#fff0bc" d="M848 163h40v18h-40z"/>';
  } else if (kind === "town") {
    for (let i = 0; i < 15; i++) {
      const x = i * 88 - 36, y = Math.round(223 + random() * 170);
      shapes += '<g transform="translate(' + x + ' ' + y + ')"><path fill="' + (i % 2 ? water : near) + '" d="M0 0h105v265H0z"/>' +
        '<path fill="' + ink + '" d="M-16 0l33-38h80l19 38z"/><path fill="' + sun + '" d="M20 18h17v32H20zM61 18h17v32H61z"/></g>';
    }
    shapes += ridge(495, 52, 3, ink);
  } else {
    shapes += ridge(378, 86, 1.4, water) + ridge(502, 96, 2, ink);
    for (let i = 0; i < 44; i++) {
      const x = Math.round(random() * 1200), h = Math.round(50 + Math.abs(x - 600) * random() * 0.6);
      shapes += '<path transform="translate(' + x + ' 554) scale(' + h / 150 + ')" fill="' + ink + '" d="M-4 60V0h-52l26-45h-10l28-56h-8l20-62 21 62h-9l30 56H30L55 0H4v60z"/>';
    }
  }
  shapes += '<g transform="translate(123 158) scale(.65)" stroke="' + ink + '" stroke-width="3.5" fill="none"><path d="M395 129q15 0 22 10 8-15 25-16M476 94q16-4 23 7 11-15 23-13M453 153q9-2 17 4 5-9 15-10"/></g>';
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 600" width="1200" height="600"><defs>' +
    '<linearGradient id="sky" x2="0" y2="1"><stop stop-color="' + sky + '"/><stop offset="1" stop-color="' + haze + '"/></linearGradient>' +
    '<linearGradient id="sea" x2="0" y2="1"><stop stop-color="' + sky + '"/><stop offset="1" stop-color="' + water + '"/></linearGradient>' +
    '</defs><path fill="url(#sky)" d="M0 0h1200v600H0z"/>' + shapes + "</svg>";
}
