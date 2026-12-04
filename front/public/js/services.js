/** CR-028 / T-049: 공개 운세 API와 연결하는 대표 서비스 17종. */
export const SERVICE_GROUPS = [
  {
    id: "flow",
    title: "오늘의 흐름",
    caption: "지금 이 순간의 기운을 살며시 들여다봐요",
    items: [
      {
        id: "daily",
        path: "/v1/fortunes/daily",
        name: "오늘의 un",
        blurb: "하루의 분위기와 마음 결",
      },
      {
        id: "weekly",
        path: "/v1/fortunes/weekly",
        name: "이번주 un",
        blurb: "한 주를 부드럽게 가로지르는 흐름",
      },
      {
        id: "monthly",
        path: "/v1/fortunes/monthly",
        name: "이달의 un",
        blurb: "달의 주기로 읽는 나의 리듬",
      },
      {
        id: "yearly",
        path: "/v1/fortunes/yearly",
        name: "연간 un",
        blurb: "사주 기반 AI 해석",
      },
    ],
  },
  {
    id: "love",
    title: "사랑 · 인연",
    caption: "마음과 관계가 자라는 방식을 살피며",
    items: [
      {
        id: "meetluck",
        path: "/v1/un/meetluck",
        name: "미팅 연애un",
        blurb: "만남 앞의 설렘과 타이밍",
      },
      {
        id: "sweetluck",
        path: "/v1/un/sweetluck",
        name: "명품 평생애정운",
        blurb: "오래가는 애정의 결",
      },
      {
        id: "love",
        path: "/v1/fortunes/love",
        name: "러브 어드바이스",
        blurb: "오늘의 사랑에 건네는 말",
      },
      {
        id: "ddiluck",
        path: "/v1/un/ddiluck",
        name: "띠별궁합풀이",
        blurb: "서로 맞닿는 결의 온도",
      },
      {
        id: "ourgrowthluck",
        path: "/v1/un/ourgrowthluck",
        name: "서로를 성장시키는 비결",
        blurb: "함께일 때 더 빛나는 방법",
      },
    ],
  },
  {
    id: "self",
    title: "특별한 나",
    caption: "태어남과 흐름이 그린 나만의 무늬",
    items: [
      {
        id: "flowerluck",
        path: "/v1/un/flowerluck",
        name: "탄생화un",
        blurb: "나를 닮은 꽃의 이야기",
      },
      {
        id: "jewelryluck",
        path: "/v1/un/jewelryluck",
        name: "탄생석un",
        blurb: "빛나는 돌이 전하는 기운",
      },
      {
        id: "preluck",
        path: "/v1/un/preluck",
        name: "도통 전생록",
        blurb: "이어져 온 이야기의 실마리",
      },
      {
        id: "studentluck",
        path: "/v1/un/studentluck",
        name: "학생un",
        blurb: "배움과 성장의 계절",
      },
      {
        id: "lifetime",
        path: "/v1/fortunes/lifetime",
        name: "평생un",
        blurb: "긴 호흡으로 읽는 나의 길",
      },
      {
        id: "biorhythm",
        path: "/v1/fortunes/biorhythm",
        name: "바이오리듬",
        blurb: "몸의 파도와 마음의 결",
      },
    ],
  },
  {
    id: "grow",
    title: "성장 · 재물",
    caption: "일과 흐름이 나란히 가는 자리",
    items: [
      {
        id: "wealth",
        path: "/v1/fortunes/wealth",
        name: "명품 평생재물운",
        blurb: "재물이 머무는 온도",
      },
      {
        id: "humanorganizationmanagement",
        path: "/v1/un/humanorganizationmanagement",
        name: "인맥 구축·조직 관리법",
        blurb: "사람과 조직이 숨 쉬는 법",
      },
    ],
  },
];

export const SERVICES = SERVICE_GROUPS.flatMap((group) => group.items);

export function findService(identifier) {
  return SERVICES.find((service) => service.id === identifier);
}

export function serviceOptions(service) {
  return {
    requiresPartner: service.id === "ourgrowthluck",
    solarOnly: service.id === "jewelryluck",
    annual: service.id === "yearly",
    extraParameters: service.path.startsWith("/v1/un/"),
  };
}
