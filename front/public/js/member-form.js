/** CR-041 / T-068: shared, explicit birth input for owner and related profiles. */

import { createBirthInput, MemberBirthError, readMemberBirth } from "./birth-input.js";
export { MemberBirthError, readMemberBirth } from "./birth-input.js";

export function readRelatedProfile(values) {
  const get = (key) => values.get ? values.get(key) : values[key];
  const relation = typeof get("relation_text") === "string" ? get("relation_text").trim() : "";
  const aliasValue = get("alias");
  const alias = typeof aliasValue === "string" ? aliasValue.trim() : "";
  if (!relation || Array.from(relation).length > 32) {
    throw new MemberBirthError("관계·호칭을 1자부터 32자까지 입력해 주세요.", "relation_text");
  }
  if (Array.from(alias).length > 40) throw new MemberBirthError("별칭·이니셜은 40자까지 입력해 주세요.", "alias");
  return { relation_text: relation, alias: alias || null, birth: readMemberBirth(values) };
}

export function createMemberBirthForm(document = globalThis.document, { includeProfileFields = false } = {}) {
  const create = (tag, text) => {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = text;
    return element;
  };
  const form = create("form");
  form.className = "member-birth-form";
  form.setAttribute("autocomplete", "off");
  form.noValidate = true;
  const group = create("fieldset");
  const legend = create("legend", "내 사주 정보");
  group.append(legend);
  const fields = new Map();
  function field(name, labelText, options, type = "number") {
    const label = create("label"); label.setAttribute("for", `member-${name}`);
    label.append(create("span", labelText));
    const input = create(options ? "select" : "input");
    input.id = `member-${name}`; input.name = name; input.required = true;
    if (options) {
      const empty = create("option", "선택해 주세요"); empty.value = ""; input.append(empty);
      for (const [value, title] of options) { const option = create("option", title); option.value = value; input.append(option); }
      input.value = "";
    } else { input.type = type; if (type === "number") input.setAttribute("inputmode", "numeric"); input.value = ""; }
    label.append(input); fields.set(name, input);
    return label;
  }
  let profileFields;
  if (includeProfileFields) {
    profileFields = create("div"); profileFields.className = "member-profile-fields";
    profileFields.append(field("relation_text", "관계·호칭", undefined, "text"), field("alias", "별칭·이니셜 (선택)", undefined, "text"));
    fields.get("relation_text").maxLength = 32;
    fields.get("alias").maxLength = 40; fields.get("alias").required = false;
    const suggestions = create("div"); suggestions.className = "member-relation-suggestions";
    for (const text of ["배우자", "형", "누나", "동생", "자녀", "부모", "친구", "지인"]) {
      const choice = create("button", text); choice.type = "button";
      choice.addEventListener("click", () => {
        if (group.disabled) return;
        fields.get("relation_text").value = text; fields.get("relation_text").focus();
      });
      suggestions.append(choice);
    }
    profileFields.append(suggestions); group.append(profileFields);
  }
  const birthInput = createBirthInput(document, { prefix: "member", title: "생년월일과 태어난 시각" });
  group.append(birthInput.element);
  const save = create("button", "사주 정보 저장하기"); save.type = "submit"; save.className = "btn btn-primary member-save";
  form.append(group, save);
  const api = {
    element: form,
    fill(birth) {
      for (const input of fields.values()) input.value = "";
      birthInput.fill(birth);
    },
    fillProfile(record) {
      api.fill(record?.birth || null);
      if (profileFields) {
        fields.get("relation_text").value = record?.relation_text || "";
        fields.get("alias").value = record?.alias || "";
      }
    },
    setProfileMode(enabled) {
      legend.textContent = enabled ? "가족·지인 정보" : "내 사주 정보";
      if (profileFields) {
        profileFields.hidden = !enabled;
        fields.get("relation_text").disabled = !enabled; fields.get("alias").disabled = !enabled;
      }
      save.textContent = enabled ? "프로필 저장하기" : "사주 정보 저장하기";
    },
    read() { return birthInput.read(); },
    readProfile() { return readRelatedProfile({ ...birthInput.read(), relation_text: fields.get("relation_text")?.value, alias: fields.get("alias")?.value }); },
    setBusy(busy) { group.disabled = busy; save.disabled = busy; form.setAttribute("aria-busy", String(busy)); },
    focus(field = "birth_date") { if (fields.has(field)) fields.get(field).focus(); else birthInput.focus(field); },
  };
  api.setProfileMode(false);
  return api;
}
