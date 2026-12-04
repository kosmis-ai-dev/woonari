import { brandMark } from "./brand.js";
import { SERVICE_GROUPS } from "./services.js";
import MASCOT from "../images/mascot.png";

const app = document.querySelector("#app");

function mascotImg(alt = "", extraClass = "") {
  const cls = extraClass ? ` class="${extraClass}"` : "";
  return `<img${cls} src="${MASCOT}" alt="${alt}" width="804" height="804" />`;
}

function renderServices() {
  return SERVICE_GROUPS.map(
    (group) => `
    <section class="group" aria-labelledby="g-${group.id}">
      <h3 class="group-title" id="g-${group.id}">${group.title}</h3>
      <p class="group-caption">${group.caption}</p>
      <div class="service-list">
        ${group.items
          .map(
            (item) => `
          <button
            type="button"
            class="service"
            data-service="${item.id}"
            data-name="${item.name}"
            aria-label="${item.name} — 곧 열려요"
          >
            <span class="service-name">${item.name}</span>
            <span class="service-go">soon</span>
            <span class="service-blurb">${item.blurb}</span>
          </button>
        `,
          )
          .join("")}
      </div>
    </section>
  `,
  ).join("");
}

app.innerHTML = `
  <div class="site">
    <header class="topbar">
      ${brandMark({ size: "sm", link: true })}
      <div class="mascot-chip" aria-hidden="true">
        ${mascotImg()}
      </div>
    </header>

    <main id="top">
      <section class="hero" aria-label="운아리 소개">
        <div class="hero-stage" aria-hidden="true">
          <div class="hero-mascot">
            ${mascotImg()}
          </div>
        </div>
        <div class="hero-copy">
          ${brandMark({ size: "hero" })}
          <p class="hero-line">오늘의 마음이 조금 더 따뜻해지도록</p>
          <p class="hero-sub">
            운아리가 사주와 흐름을 살며시 읽어, 나를 위한 un을 건네드려요.
          </p>
          <div class="cta-row">
            <a class="btn btn-primary" href="#services">
              <span class="wand" aria-hidden="true"></span>
              un 둘러보기
            </a>
            <button type="button" class="btn btn-ghost" data-hello>
              운아리에게 인사
            </button>
          </div>
        </div>
      </section>

      <section class="section" id="services">
        <div class="section-head">
          <span class="section-kicker">services</span>
          <h2 class="section-title">먼저 만날 17가지 un</h2>
          <p class="section-desc">
            API 연결 전, 우선 열릴 서비스만 모아 두었어요. 눌러 보시면 운아리가 알려드릴게요.
          </p>
        </div>

        <aside class="guide" aria-label="마스코트 안내">
          <div class="guide-mascot">
            ${mascotImg("운아리 마스코트")}
          </div>
          <p>
            <strong>안녕, 나는 운아리야.</strong><br />
            별빛 지팡이로 네 흐름을 살피며, 부담 없이 읽히는 말로 전해줄게.
          </p>
        </aside>

        ${renderServices()}
      </section>

      <aside class="soon" aria-label="준비 중 안내">
        <div class="soon-mascot">
          ${mascotImg()}
        </div>
        <div>
          <h3>아직 결과는 준비 중이에요</h3>
          <p>
            이번 화면은 메인 한 장만 먼저 열어 둔 상태예요. 곧 생년월일을 받아
            따뜻한 본문으로 이어질 예정이에요.
          </p>
        </div>
      </aside>
    </main>

    <footer class="footer">
      <div class="footer-mascot">
        ${mascotImg()}
      </div>
      ${brandMark({ size: "sm" })}
      <p>woonari · 나를 위한 따뜻한 un<br />© 운아리</p>
    </footer>
  </div>

  <div class="toast" role="status" aria-live="polite" hidden>
    <div class="toast-mascot">
      ${mascotImg()}
    </div>
    <div>
      <strong class="toast-title">곧 만나</strong>
      <span class="toast-body">조금만 기다려 줄래?</span>
    </div>
  </div>
`;

const toast = app.querySelector(".toast");
const toastTitle = app.querySelector(".toast-title");
const toastBody = app.querySelector(".toast-body");
let toastTimer;

function showToast(title, body) {
  toast.hidden = false;
  toastTitle.textContent = title;
  toastBody.textContent = body;
  requestAnimationFrame(() => toast.classList.add("show"));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.classList.remove("show");
    setTimeout(() => {
      toast.hidden = true;
    }, 320);
  }, 2600);
}

app.querySelector("[data-hello]")?.addEventListener("click", () => {
  showToast("안녕!", "나는 운아리야. 오늘도 네 곁에 있을게.");
});

app.querySelectorAll(".service").forEach((btn) => {
  btn.addEventListener("click", () => {
    const name = btn.dataset.name;
    showToast(
      `${name}`,
      "아직 API는 연결 전이야. 메인만 먼저 열어 두었어.",
    );
  });
});
