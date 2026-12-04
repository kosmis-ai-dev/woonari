/** 인라인 워드마크 — 페이지 폰트가 바로 적용되도록 */
export function brandMark({ size = "sm", link = false } = {}) {
  const cls = `brand-lockup brand-lockup--${size}`;
  const inner = `
    <span class="brand-ko" lang="ko">운아리</span>
    <span class="brand-en" lang="en">
      <span>w</span><span class="brand-moon" aria-hidden="true" title="o"></span><span>onari</span>
    </span>
  `;
  if (link) {
    return `<a class="${cls}" href="#top" aria-label="운아리 홈">${inner}</a>`;
  }
  return `<div class="${cls}" aria-label="운아리 woonari">${inner}</div>`;
}
