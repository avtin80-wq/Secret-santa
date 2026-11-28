"use strict";

// This site has no backend, accounts or tracking. Each invitation contains
// an independently encrypted assignment, including its own decryption key.
// A person who knows an invitation URL can reveal that invitation; keep it private.

const STORAGE_KEY = "secret-santa-organizer-v2";
const $ = (selector) => document.querySelector(selector);
const homeView = $("#homeView");
const hostView = $("#hostView");
const giftView = $("#giftView");
let activeDraw = null;

function showView(view) {
  for (const element of [homeView, hostView, giftView]) element.hidden = element !== view;
  document.title = (view === giftView ? "Твой секретный подарок" : view === hostView ? "Ваша жеребьёвка" : "Тайный Санта — волшебная жеребьёвка") + " | Тайный Санта";
  window.scrollTo({ top: 0, behavior: "instant" });
}

function parseNames(text) {
  return text.split(/[\n,;]+/).map((name) => name.normalize("NFC").trim().replace(/\s+/g, " ")).filter(Boolean);
}

function updateNameCount() {
  const names = parseNames($("#names").value);
  const duplicates = new Set(names.map((name) => name.toLocaleLowerCase("ru"))).size !== names.length;
  $("#nameCount").textContent = `${names.length} / 60`;
  $("#nameCount").classList.toggle("count-good", names.length >= 3 && names.length <= 60 && !duplicates);
  $("#drawButton").disabled = names.length < 3 || names.length > 60 || duplicates;
}

function secureIndex(maxInclusive) {
  const range = maxInclusive + 1;
  const limit = Math.floor(0x1_0000_0000 / range) * range;
  const buffer = new Uint32Array(1);
  do { crypto.getRandomValues(buffer); } while (buffer[0] >= limit);
  return buffer[0] % range;
}

function assignCycle(names) {
  const shuffled = [...names];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = secureIndex(i);
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return new Map(shuffled.map((name, index) => [name, shuffled[(index + 1) % shuffled.length]]));
}

function base64url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64url(value) {
  if (!/^[A-Za-z0-9_-]+$/.test(value) || value.length > 6000) throw new Error("Ссылка повреждена.");
  const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
}

async function encodeInvitation(data) {
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
  const rawKey = new Uint8Array(await crypto.subtle.exportKey("raw", key));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(JSON.stringify(data));
  const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoded));
  const result = new Uint8Array(rawKey.length + iv.length + encrypted.length);
  result.set(rawKey);
  result.set(iv, rawKey.length);
  result.set(encrypted, rawKey.length + iv.length);
  return base64url(result);
}

async function decodeInvitation(fragment) {
  const bytes = fromBase64url(fragment);
  if (bytes.length < 60) throw new Error("Ссылка повреждена.");
  const key = await crypto.subtle.importKey("raw", bytes.slice(0, 32), { name: "AES-GCM" }, false, ["decrypt"]);
  const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.slice(32, 44) }, key, bytes.slice(44));
  const data = JSON.parse(new TextDecoder().decode(plaintext));
  if (data.v !== 1 || typeof data.giver !== "string" || typeof data.recipient !== "string" || !data.giver || !data.recipient) {
    throw new Error("Некорректное приглашение.");
  }
  return data;
}

function siteUrl() {
  const url = new URL(window.location.href);
  url.hash = "";
  url.search = "";
  return url;
}

function getSavedDraw() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (!saved) return null;
    const value = JSON.parse(saved);
    if (!Array.isArray(value.people) || value.people.length < 3) return null;
    return value;
  } catch { return null; }
}

function setNotice(message) {
  $("#hostNotice").textContent = message;
  window.setTimeout(() => { if ($("#hostNotice").textContent === message) $("#hostNotice").textContent = ""; }, 2900);
}

async function copyText(value) {
  if (navigator.clipboard && window.isSecureContext) {
    await navigator.clipboard.writeText(value);
    return;
  }
  const field = document.createElement("textarea");
  field.value = value;
  field.style.position = "fixed";
  field.style.opacity = "0";
  document.body.append(field);
  field.select();
  const success = document.execCommand("copy");
  field.remove();
  if (!success) throw new Error("Копирование недоступно.");
}

function giftMessage(person) {
  return `🎅 ${person.name}, тебе пришло приглашение на Тайного Санту!\nОткрой свою секретную ссылку:\n${person.url}\n🤫 Никому не рассказывай!`;
}

function formatDate(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || "")) return "";
  return new Date(`${date}T12:00:00`).toLocaleDateString("ru-RU", { day: "numeric", month: "long", year: "numeric" });
}

function showDashboard(draw) {
  activeDraw = draw;
  showView(hostView);
  $("#hostTitle").textContent = draw.title;
  const meta = $("#hostMeta");
  meta.replaceChildren();
  for (const item of [`☃ ${draw.people.length} участников`, draw.budget ? `🎁 ${draw.budget}` : "", draw.date ? `▦ ${formatDate(draw.date)}` : ""]) {
    if (!item) continue;
    const span = document.createElement("span"); span.textContent = item; meta.append(span);
  }

  const list = $("#peopleList");
  list.replaceChildren();
  const colors = ["#fbe6d9", "#dcebe2", "#ece3f6", "#f9e7c9", "#dcebf3"];
  draw.people.forEach((person, index) => {
    const li = document.createElement("li"); li.className = "participant-row";
    const avatar = document.createElement("span"); avatar.className = "person-avatar";
    avatar.style.background = colors[index % colors.length]; avatar.textContent = person.name.slice(0, 1).toUpperCase();
    const name = document.createElement("span"); name.className = "person-name"; name.textContent = person.name;
    const privacy = document.createElement("span"); privacy.className = "person-private"; privacy.textContent = "♧ Секретно";
    const button = document.createElement("button"); button.type = "button"; button.className = "copy-button";
    button.textContent = "▢ Копировать"; button.setAttribute("aria-label", `Скопировать ссылку для ${person.name}`);
    button.addEventListener("click", async () => {
      try { await copyText(giftMessage(person)); button.textContent = "✓ Готово"; setTimeout(() => button.textContent = "▢ Копировать", 2400); }
      catch { setNotice("Не удалось скопировать. Попробуйте скачать список ссылок."); }
    });
    li.append(avatar, name, privacy, button); list.append(li);
  });
}

async function createDraw(event) {
  event.preventDefault();
  const formError = $("#formError"); formError.hidden = true;
  const names = parseNames($("#names").value);
  const unique = new Set(names.map((name) => name.toLocaleLowerCase("ru")));
  if (names.length < 3 || names.length > 60) { formError.textContent = "Нужно от 3 до 60 участников."; formError.hidden = false; return; }
  if (unique.size !== names.length) { formError.textContent = "Участники должны иметь разные имена. Добавьте фамилию или инициал."; formError.hidden = false; return; }
  if (names.some((name) => name.length > 52)) { formError.textContent = "Имя не должно превышать 52 символа."; formError.hidden = false; return; }
  if (!window.crypto?.subtle) { formError.textContent = "Для секретных ссылок требуется HTTPS. Опубликуйте сайт на защищённом адресе."; formError.hidden = false; return; }

  const button = $("#drawButton"); button.disabled = true; button.textContent = "✳ Готовим волшебство...";
  try {
    const draw = {
      title: $("#title").value.trim() || "Наш Тайный Санта",
      budget: $("#budget").value.trim(), date: $("#date").value, note: $("#note").value.trim(), people: [],
    };
    const assignments = assignCycle(names);
    const base = siteUrl();
    for (const name of names) {
      const fragment = await encodeInvitation({ v: 1, giver: name, recipient: assignments.get(name), title: draw.title, budget: draw.budget, date: draw.date, note: draw.note });
      const url = new URL(base);
      url.hash = `gift=${fragment}`;
      draw.people.push({ name, url: url.toString() });
    }

    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(draw)); } catch { /* The download option still works. */ }
    history.pushState(null, "", `${base}#organizer`);
    showDashboard(draw);
  } catch (error) {
    formError.textContent = error instanceof Error ? error.message : "Не удалось провести жеребьёвку.";
    formError.hidden = false;
  } finally {
    button.textContent = "✳ Провести жеребьёвку";
    updateNameCount();
  }
}

async function openGift(fragment) {
  showView(giftView);
  $("#giftError").hidden = true;
  $("#giftContent").hidden = true;
  try {
    const gift = await decodeInvitation(fragment);
    $("#giftContent").hidden = false;
    $("#giftGiver").textContent = `Привет, ${gift.giver}! ✦`;
    $("#recipientName").textContent = gift.recipient;
    $("#recipientReveal").hidden = true;
    $("#mysteryGift").hidden = false;
    $("#revealButton").hidden = false;
    $("#giftHeading").innerHTML = "Для тебя есть <em>секрет!</em>";
    $("#giftSubtitle").textContent = "Тебя выбрали для новогодней миссии. Готов узнать, кому ты даришь подарок?";

    const details = $("#giftDetails"); details.replaceChildren();
    for (const item of [gift.title, gift.budget ? `🎁 Бюджет: ${gift.budget}` : "", gift.date ? `▦ Обмен подарками: ${formatDate(gift.date)}` : "", gift.note ? `«${gift.note}»` : ""]) {
      if (!item) continue;
      const line = document.createElement(item === gift.title ? "strong" : "span");
      line.textContent = item; details.append(line);
    }
    details.hidden = details.childElementCount === 0;
  } catch {
    $("#giftError").textContent = "Не получилось открыть приглашение. Возможно, ссылка была скопирована не полностью.";
    $("#giftError").hidden = false;
  }
}

function route() {
  if (location.hash.startsWith("#gift=")) return void openGift(location.hash.slice(6));
  if (location.hash === "#organizer") {
    const draw = getSavedDraw();
    if (draw) return showDashboard(draw);
    history.replaceState(null, "", siteUrl());
  }
  showView(homeView);
  $("#resumeButton").hidden = !getSavedDraw();
}

$("#names").addEventListener("input", updateNameCount);
$("#drawForm").addEventListener("submit", createDraw);
$("#copyAll").addEventListener("click", async () => {
  const draw = activeDraw || getSavedDraw();
  if (!draw) return setNotice("Сохраните ссылки с помощью кнопки «Скачать список».");
  try { await copyText(draw.people.map(giftMessage).join("\n\n──────\n\n")); setNotice("Все приглашения скопированы!"); }
  catch { setNotice("Не получилось скопировать. Скачайте список ссылок."); }
});
$("#downloadLinks").addEventListener("click", () => {
  const draw = activeDraw || getSavedDraw();
  if (!draw) return setNotice("Список больше недоступен в этом браузере.");
  const text = `${draw.title}\nСЕКРЕТНЫЕ ПРИГЛАШЕНИЯ — НИКОМУ НЕ ОТПРАВЛЯЙТЕ ВЕСЬ СПИСОК\n\n${draw.people.map(giftMessage).join("\n\n──────\n\n")}`;
  const link = document.createElement("a");
  const url = URL.createObjectURL(new Blob(["\ufeff", text], { type: "text/plain;charset=utf-8" }));
  link.href = url; link.download = "secret-santa-invitations.txt";
  document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1200);
  setNotice("Список приглашений скачан.");
});
$("#resumeButton").addEventListener("click", () => { history.pushState(null, "", `${siteUrl()}#organizer`); route(); });
$("#newDraw").addEventListener("click", () => { history.pushState(null, "", siteUrl()); route(); });
$("#revealButton").addEventListener("click", () => {
  $("#recipientReveal").hidden = false;
  $("#mysteryGift").hidden = true;
  $("#revealButton").hidden = true;
  $("#giftHeading").innerHTML = "Твой секрет <em>раскрыт!</em>";
  $("#giftSubtitle").textContent = "Ш-ш-ш... Не выдавай, кому ты готовишь подарок!";
});
window.addEventListener("hashchange", route);
window.addEventListener("popstate", route);

updateNameCount();
route();

