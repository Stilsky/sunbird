const PIN_SVG =
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">` +
  `<path d="M16 4l4 4-1.5 1.5-1-.5-3 3 .5 3.5L13.5 17 10 13.5 5.5 18 4 16.5 8.5 12 5 8.5 6.5 7 10 7.5l3-3-.5-1L14 2l2 2z"/>` +
  `</svg>`;

phoenix.ui.addMessageAccessory({
  placement: "header",
  priority: 5,
  render(ctx) {
    if (!ctx.message?.pinned) return null;
    return {
      text: "📌",
      color: 0xFF94_9BA4,
      icons: [{ svg: PIN_SVG, color: 0xFF94_9BA4 }],
    };
  },
});
