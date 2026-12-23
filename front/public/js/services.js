/** CR-039 / T-065: 공개 운세 API와 연결하는 대표 서비스 15종. */
export const SERVICE_GROUPS = [
  {
    id: "flow",
    title: "나의 운세",
    caption: "오늘부터 앞으로의 삶까지 살펴봐요",
    items: [
      {
        id: "daily",
        path: "/v1/fortunes/daily",
        name: "오늘의 운세",
        blurb: "하루의 분위기와 마음 결",
      },
      {
        id: "yearly",
        path: "/v1/fortunes/yearly",
        name: "연간 운세",
        featuredYear: 2027,
        blurb: "새해, 어떤 기회가 찾아올까?",
      },
      {
        id: "lifetime",
        path: "/v1/fortunes/lifetime",
        name: "평생운세",
        blurb: "긴 호흡으로 읽는 나의 길",
      },
      {
        id: "wealth",
        path: "/v1/fortunes/wealth",
        name: "나의 재물운",
        blurb: "나에게 맞는 재물의 흐름",
      },
      {
        id: "studentluck",
        path: "/v1/un/studentluck",
        name: "오늘의 공부운",
        blurb: "시험 전, 나만의 집중법은?",
      },
    ],
  },
  {
    id: "love",
    title: "사랑·인간관계",
    caption: "사랑과 사람 사이의 마음을 살펴봐요",
    items: [
      {
        id: "meetluck",
        path: "/v1/un/meetluck",
        name: "미팅 연애운세",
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
      {
        id: "humanorganizationmanagement",
        path: "/v1/un/humanorganizationmanagement",
        name: "인간관계 운세",
        blurb: "사람들과 편안하게 어울리는 방법",
      },
    ],
  },
  {
    id: "self",
    title: "나를 알아보기",
    caption: "나만의 이야기와 일상의 리듬을 만나요",
    items: [
      {
        id: "flowerluck",
        path: "/v1/un/flowerluck",
        name: "탄생화운세",
        blurb: "나를 닮은 꽃의 이야기",
      },
      {
        id: "jewelryluck",
        path: "/v1/un/jewelryluck",
        name: "탄생석운세",
        blurb: "빛나는 돌이 전하는 기운",
      },
      {
        id: "preluck",
        path: "/v1/un/preluck",
        name: "재미로 보는 내전생",
        blurb: "이어져 온 이야기의 실마리",
      },
      {
        id: "biorhythm",
        path: "/v1/fortunes/biorhythm",
        name: "바이오리듬",
        blurb: "몸의 파도와 마음의 결",
      },
    ],
  },
];

export const SERVICES = SERVICE_GROUPS.flatMap((group) => group.items);
export const SELF_SERVICES = SERVICE_GROUPS.find((group) => group.id === "self").items;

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
