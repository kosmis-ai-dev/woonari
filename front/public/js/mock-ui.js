/** CR-048 / T-079: quick access to each screen using fictional examples. */
export function mountMockTools({ client, auth, container, document = globalThis.document,
  location = globalThis.location } = {}) {
  if (!client.isMock) return;
  const panel = document.createElement("aside");
  panel.className = "mock-tools";
  panel.setAttribute("aria-label", "화면 미리보기 메뉴");
  const title = document.createElement("strong");
  title.textContent = "화면 미리보기 · 샘플 데이터";
  const description = document.createElement("p");
  description.textContent = "실제 로그인 없이 둘러보세요. 입력한 예시는 이 탭에서만 임시 보관하며, 운세·오행은 화면 확인용이에요.";
  const navigation = document.createElement("nav");
  navigation.setAttribute("aria-label", "미리보기 화면 이동");
  for (const [label, href] of [["홈", "/"], ["사주·오행", "/my-saju.html"], ["운세 목록", "/#services"]]) {
    const link = document.createElement("a");
    link.textContent = label; link.href = href;
    link.addEventListener("click", async (event) => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      await client.login("naver");
      location.assign(href);
    });
    navigation.append(link);
  }
  function action(label, work) {
    const button = document.createElement("button");
    button.type = "button"; button.textContent = label;
    button.addEventListener("click", async () => {
      button.disabled = true;
      try { await work(button); } finally { button.disabled = false; }
    });
    navigation.append(button);
  }
  action("로그인 화면", async (trigger) => { await auth.ready; await auth.open(trigger); });
  action("빈 등록 화면", async () => {
    await client.reset({ registered: false });
    location.assign("/my-saju.html");
  });
  action("샘플 복원", async () => { await client.reset(); location.assign(location.pathname + location.hash); });
  panel.append(title, description, navigation);
  container.prepend(panel);
  return panel;
}
