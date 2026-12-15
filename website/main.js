const system = window.matchMedia("(prefers-color-scheme: dark)");
const root = document.documentElement;
const toggle = document.querySelector(".theme-switch");
function updateToggle() {
  const dark =
    root.classList.contains("dark") ||
    (!root.classList.contains("light") && system.matches);
  toggle.setAttribute("aria-pressed", String(dark));
  toggle.title = dark ? "Switch to light mode" : "Switch to dark mode";
}
function setTheme(theme) {
  root.classList.toggle("dark", theme === "dark");
  root.classList.toggle("light", theme === "light");
  updateToggle();
}
updateToggle();
toggle.hidden = false;
system.addEventListener("change", updateToggle);
window.addEventListener("storage", (event) => {
  if (!event.key || event.key === "openstellarfirm-theme")
    setTheme(event.newValue);
});
toggle.addEventListener("click", () => {
  const theme =
    toggle.getAttribute("aria-pressed") === "true" ? "light" : "dark";
  setTheme(theme);
  try {
    localStorage.setItem("openstellarfirm-theme", theme);
  } catch {
    // Keep working for this visit when the browser blocks storage.
  }
});

const preview = document.querySelector(".preview");
preview.href = preview.querySelector("img").src;

for (const row of document.querySelectorAll("article")) {
  const button = document.createElement("button");
  button.type = "button";
  const role = row.querySelector("h3").textContent;
  function setLabel(label) {
    button.textContent = label;
    button.setAttribute("aria-label", `${label} for ${role}`);
  }
  setLabel("Copy prompt");
  button.setAttribute("aria-live", "polite");
  row.append(button);
  let timer;
  button.addEventListener("click", async () => {
    const prompt = row.querySelector("p");
    clearTimeout(timer);
    try {
      await navigator.clipboard.writeText(prompt.textContent);
      setLabel("Copied ✓");
    } catch {
      window.getSelection()?.selectAllChildren(prompt);
      setLabel("Copy manually");
    }
    timer = setTimeout(() => {
      setLabel("Copy prompt");
    }, 2400);
  });
}
