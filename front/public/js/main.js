import { brandMark } from "./brand.js";
import { SERVICE_GROUPS, SERVICES } from "./services.js";
import MASCOT from "../images/mascot.png";
import { createFortuneDialog } from "./fortune-form.js";
import { createAuthUI } from "./auth-ui.js";
import { startFrontend } from "./auth-api.js";
import { createFrontendClient, frontendDataMode } from "./frontend-client.js";
import { mountJourney } from "./journey.js";

startFrontend(globalThis.location, () => {
  if (frontendDataMode() === "mock") mountJourney({ container: document.querySelector("#app") });
  else mountMain();
});

function mountMain() {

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
              aria-label="${item.name} 보기"
            >
              <span class="service-name">${item.name}</span>
              <span class="service-go">풀이 →</span>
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
        <div class="topbar-actions">
          <div class="mascot-chip" aria-hidden="true">${mascotImg()}</div>
          <div data-auth-container></div>
        </div>
      </header>
      <p class="auth-feedback" data-auth-notice role="status" hidden></p>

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
              운아리가 사주와 흐름을 살며시 읽어, 나를 위한 운세를 건네드려요.
            </p>
            <div class="cta-row">
              <a class="btn btn-primary" href="#services">
                <span class="wand" aria-hidden="true"></span>
                운세 둘러보기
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
            <h2 class="section-title">나를 위한 ${SERVICES.length}가지 운세</h2>
            <p class="section-desc">
              생년월일과 태어난 시각으로, 나에게 닿는 이야기를 만나 보세요.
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

        <aside class="soon" aria-label="입력 정보 안내">
          <div class="soon-mascot">
            ${mascotImg()}
          </div>
          <div>
            <h3>오늘의 나를 살피는 작은 시간</h3>
            <p>
              입력한 정보는 이 기기에 별도로 저장하지 않아요.
              마음에 남는 이야기를 천천히 읽고, 나의 하루에 담아 보세요.
            </p>
          </div>
        </aside>
      </main>

      <footer class="footer">
        <div class="footer-mascot">
          ${mascotImg()}
        </div>
        ${brandMark({ size: "sm" })}
        <p>woonari · 나를 위한 따뜻한 운세<br />© 운아리</p>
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
  const client = createFrontendClient();
  if (client.isMock) app.querySelector(".soon p").textContent = "지금은 화면을 확인하는 샘플 데이터예요. 입력한 예시는 이 탭에서만 임시 보관하고 실제 계정에는 저장하지 않아요.";
  let auth;
  const fortuneDialog = createFortuneDialog({ mascotUrl: MASCOT, client,
    onLogin: (trigger) => auth.open(trigger),
    onSessionExpired: () => auth.expireSession(),
    onVerifiedSession: (session) => auth.confirmSession(session),
    onRegistrationRequired: () => globalThis.location.assign("/my-saju.html"),
  });
  auth = createAuthUI({
    container: app.querySelector("[data-auth-container]"),
    noticeElement: app.querySelector("[data-auth-notice]"),
    client,
    onSessionChange(session) {
      fortuneDialog.updateSession(session);
      if (!client.isMock && session.authenticated && session.requires_birth_registration) {
        globalThis.location.replace("/my-saju.html");
      }
    },
  });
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
      fortuneDialog.open(btn.dataset.service, btn);
    });
  });
}
