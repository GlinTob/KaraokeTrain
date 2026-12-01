// ====================================================================
// MÓDULO CONFIGURACIÓN COMPLETO
// Gestor de Preferencias Locales, Diagnóstico de Micrófonos y Selector de Avatares Pop
// ====================================================================

// Helpers seguros para localStorage (modo incógnito puede lanzar SecurityError)
function safeGetItem(key, fallback = null) {
  try { return localStorage.getItem(key) ?? fallback; } catch (e) { return fallback; }
}
function safeSetItem(key, value) {
  try { localStorage.setItem(key, value); } catch (e) {}
}

// ====================================================================
// ESTADO INTERNO
// ====================================================================

// Estado por micrófono para evitar race conditions
const micTestState = {
  1: { audioContext: null, stream: null, analyser: null, animationId: null, timeoutId: null },
  2: { audioContext: null, stream: null, analyser: null, animationId: null, timeoutId: null }
};

let activeAvatarUser = "P1";
let settingsInitialized = false;

// --- Estado del mazo de cartas por usuario (solo navegación, no ocultar avatares) ---
let avatarDeckIndex = { P1: 0, P2: 0 }; // índice actual de la carta visible
const avatarDeckTotal = { P1: 0, P2: 0 }; // se poblará al renderizar

const EMOJI_OPTIONS = [
  "⚛️", "🐱", "🤔", "😺", "🐶", "🦊", "🐻", "🐼", "🐰",
  "🕷️", "🦇", "🦸", "👸", "🤖", "💚", "🛡️", "⭐", "🔥",
  "💎", "🎵", "🎤", "👑", "🧠", "🎩", "🎼", "🎨", "📜",
  "🍄", "🦔", "⚔️", "👽", "🎈", "⚡", "🦍", "🌈", "🍀", "🔭",
  "🍭", "🥩", "🍉", "🍋", "🔮", "🪀", "🎁", "🎖️", "🐉",
  "🎻", "🎺", "☎️", "⚖️", "🛁", "🧬", "💉", "🔬", "🧫",
  "🙊", "🙉", "🙈", "💁‍♀️", "💁‍♂️", "🐬", "🐢", "🦚", "🦋",
  "🧨", "🍧", "🍗", "🎠", "🌞", "🪐", "☄️", "🌬️", "🌌",
  "🥷", "🐝", "🦄", "🦖", "🧜‍♀️", "🧙", "🧚", "🦜", "🦥",
  "🐙", "🦁", "🐊", "🦢", "🦓", "🐳", "🦈", "🌺",
  "☀️", "🌙", "✨", "🌟", "🎯"
];

// ====================================================================
// BASE DE DATOS DE AVATARES
// ====================================================================

const AVATAR_CATEGORIES = {
  superheroes: {
    name: "Superhéroes",
    icon: "⚡",
    color: "#FF6B6B",
    characters: [
      { id: "batman", name: "Batman", img: "../assets/avatares/batman.png" },
      { id: "black-panther", name: "Black Panther", img: "../assets/avatares/black-panther.png" },
      { id: "captain-america", name: "Captain America", img: "../assets/avatares/captain-america.png" },
      { id: "cyclops", name: "Cyclops", img: "../assets/avatares/cyclops.png" },
      { id: "deadpool", name: "Deadpool", img: "../assets/avatares/deadpool.png" },
      { id: "flash", name: "Flash", img: "../assets/avatares/flash.png" },
      { id: "gambit", name: "Gambit", img: "../assets/avatares/gambit.png" },
      { id: "hulk", name: "Hulk", img: "../assets/avatares/hulk.png" },
      { id: "iron-man", name: "Iron Man", img: "../assets/avatares/iron-man.png" },
      { id: "jean-grey", name: "Jean Grey", img: "../assets/avatares/jean-grey.png" },
      { id: "spider-man", name: "Spider Man", img: "../assets/avatares/spider-man.png" },
      { id: "storm", name: "Storm", img: "../assets/avatares/storm.png" },
      { id: "superman", name: "Superman", img: "../assets/avatares/superman.png" },
      { id: "thor", name: "Thor", img: "../assets/avatares/thor.png" },
      { id: "venom", name: "Venom", img: "../assets/avatares/venom.png" },
      { id: "wonder-woman", name: "Wonder Woman", img: "../assets/avatares/wonder-woman.png" },
      { id: "human-torch", name: "Human Torch", img: "../assets/avatares/human-torch.png" },
      { id: "beast", name: "Beast", img: "../assets/avatares/beast.png" },
      { id: "fantastic-four", name: "Fantastic Four", img: "../assets/avatares/fantastic-four.png" },
      { id: "wolverine", name: "Wolverine", img: "../assets/avatares/wolverine.png" },
      { id: "green-lantern", name: "Green Lantern", img: "../assets/avatares/green-lantern.png" },
      { id: "grey", name: "Grey", img: "../assets/avatares/grey.png" },
      { id: "magneto", name: "Magneto", img: "../assets/avatares/magneto.png" },
      { id: "mysterio", name: "Mysterio", img: "../assets/avatares/mysterio.png" },
      { id: "professor-x", name: "Professor X", img: "../assets/avatares/professor-x.png" },
      { id: "avengers", name: "Avengers", img: "../assets/avatares/avengers.png" },
      { id: "x-men", name: "X-Men", img: "../assets/avatares/x-men.png" },
    ]
  },
  // ... otras categorías podrían estar definidas aquí
};

// ====================================================================
// INICIALIZACIÓN DE AVATARES
// ====================================================================

function initializeAvatarSelector() {
  initializeAvatarUserTabs();

  ["P1", "P2"].forEach((user) => {
    const tabsContainer = $("avatarCategoryTabs" + user);
    if (tabsContainer) tabsContainer.innerHTML = "";

    Object.entries(AVATAR_CATEGORIES).forEach(([key, category]) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "avatar-category-tab" + (key === "superheroes" ? " active" : "");
      btn.dataset.category = key;
      btn.innerHTML = `${category.icon} ${category.name}`;
      btn.onclick = () => switchAvatarCategory(user, key);
      tabsContainer.appendChild(btn);
    });

    renderAvatarGrid(user, "superheroes");
  });
}

function initializeAvatarUserTabs() {
  const defaultNames = { P1: "Usuario 1", P2: "Usuario 2" };

  document.querySelectorAll(".avatar-user-tab").forEach((tab) => {
    if (tab.dataset.bound) return;
    tab.dataset.bound = "true";
    tab.addEventListener("click", (e) => {
      const target = e.target && e.target.closest ? e.target.closest(".avatar-user-input") : null;
      if (target) return;
      const user = tab.dataset.avatarUser || "P1";
      activeAvatarUser = user;
      const panel = $("avatarUserPanel" + user);
      document.querySelectorAll(".avatar-user-panel").forEach((p) => (p.style.display = "none"));
      document.querySelectorAll(".avatar-user-tab").forEach((t) => {
        t.classList.remove("active");
        t.setAttribute("aria-selected", "false");
      });
      if (panel) panel.style.display = "block";
      tab.classList.add("active");
      tab.setAttribute("aria-selected", "true");
    });
  });

  document.querySelectorAll(".avatar-user-input").forEach((input) => {
    const user = input.dataset.user || "P1";
    const keys = storageKeysForUser(user);
    input.value = safeGetItem(keys.name) || defaultNames[user];

    if (input.dataset.bound) return;
    input.dataset.bound = "true";
    input.addEventListener("click", (e) => e.stopPropagation());
    input.addEventListener("mousedown", (e) => e.stopPropagation());
    input.addEventListener("keydown", (e) => e.stopPropagation());

    input.addEventListener("input", () => {
      safeSetItem(keys.name, input.value);
      notifyAvatarChange(user);
    });

    input.addEventListener("blur", () => {
      if (!input.value.trim()) input.value = defaultNames[user];
    });
  });
}

// ====================================================================
// RENANDER GRILLA DE AVATARES
// ====================================================================

export function renderAvatarGrid(user, categoryKey) {
  const gridContainer = $("avatarGrid" + user);
  if (!gridContainer) return;

  const category = AVATAR_CATEGORIES[categoryKey] || AVATAR_CATEGORIES.superheroes;
  gridContainer.innerHTML = "";

  const saved = loadAvatarFromStorage(user);

  // Total de avatares para este usuario
  avatarDeckTotal[user] = category.characters.length;

  // Renderizar todos los avatares en un grid (NO ocultar ninguno)
  category.characters.forEach((character) => {
    const card = document.createElement("div");
    const isSelected = saved && saved.id === character.id;
    card.className = "avatar-card" + (isSelected ? " selected" : "");
    card.dataset.avatarId = character.id;
    card.onclick = () => selectAvatar(user, { ...character, category: categoryKey });
    
    // Usar imagen si está disponible, sino emoji
    const avatarImg = character.img ? `<img src="${character.img}" alt="${character.name}" style="width:80px; height:80px; border-radius:8px; object-fit:contain; background:var(--bg-main);" />` : `<div style="width:80px; height:80px; background:var(--bg-main); border-radius:8px; display:flex; align-items:center; justify-content:center; color:var(--text-main); font-size:2em;">${(character.name || "?").charAt(0).toUpperCase()}</div>`;
    
    card.innerHTML = `
      <div style="text-align:center; margin:4px 0;">
        ${avatarImg}
        <div style="font-size:0.75em; margin-top:4px; color:var(--text-muted);">${character.name}</div>
      </div>
    `;
    gridContainer.appendChild(card);
  });

  // Resetear índice del mazo cuando se renderiza nuevo contenido
  avatarDeckIndex[user] = 0;
}

// ====================================================================
// SELECCIONAR AVATAR
// ====================================================================

export function selectAvatar(user, character) {
  if (!character || !character.id) return;

  const keys = storageKeysForUser(user);
  safeSetItem(keys.avatar, JSON.stringify(character));

  document.querySelectorAll('#avatarGrid' + user + ' .avatar-card').forEach((card) => {
    card.classList.toggle("selected", card.dataset.avatarId === character.id);
  });

  notifyAvatarChange(user);
}

// Funciones auxiliares (mantenidas para compatibilidad)
function loadAvatarFromStorage(user) {
  try {
    const keys = storageKeysForUser(user);
    const saved = safeGetItem(keys.avatar);
    if (!saved) return null;

    const parsed = JSON.parse(saved);
    if (!parsed || !parsed.id) return null;

    if (parsed.category && AVATAR_CATEGORIES[parsed.category]) {
      const char = AVATAR_CATEGORIES[parsed.category].characters.find((c) => c.id === parsed.id);
      if (char) return { ...char, category: parsed.category };
    }

    for (const [categoryKey, category] of Object.entries(AVATAR_CATEGORIES)) {
      const char = category.characters.find((c) => c.id === parsed.id);
      if (char) return { ...char, category: categoryKey };
    }

    return null;
  } catch (e) {
    return null;
  }
}

function notifyAvatarChange(user) {
  const avatar = loadAvatarFromStorage(user);
  window.dispatchEvent(new CustomEvent("avatarChanged", {
    detail: {
      user,
      avatar
    }
  }));
}

window.getAvatarForUser = function (user) {
  const avatar = loadAvatarFromStorage(user);
  const keys = storageKeysForUser(user);
  return {
    avatar: avatar || null,
    name: avatar ? avatar.name : null,
    userName: safeGetItem(keys.name) || ""
  };
};
