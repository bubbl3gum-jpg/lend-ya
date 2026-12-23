// CSS optimizers can emit the same duration as 580ms or .58s. Web Animations
// takes milliseconds, even when the source custom property uses seconds.
export function duration(style: CSSStyleDeclaration, token: "--motion-panel" | "--motion-photo" | "--motion-page") {
  const time = style.getPropertyValue(token).trim();
  return Number.parseFloat(time) * (time.endsWith("ms") ? 1 : 1000) || 0;
}
