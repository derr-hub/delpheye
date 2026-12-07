/** The texts of "update", in every language DelphEye speaks. */
export const uk = {
  update: {
    check: "перевірити оновлення",
    checking: "перевіряю…",
    latest: "остання версія",
    failed: "не вдалося перевірити",
    available: "Нова версія {{version}}",
    title: "Доступна версія {{version}}",
    current: "Зараз встановлена {{version}}",
    how: "DelphEye завантажить оновлення, встановить його й перезапуститься. Журнал, карантин і налаштування збережуться.",
    install: "Оновити",
    later: "Пізніше",
    downloading: "Завантажую… {{value}}%",
    error: "Не вдалося оновити: {{message}}",
  },
};

export const en: typeof uk = {
  update: {
    check: "check for updates",
    checking: "checking…",
    latest: "up to date",
    failed: "could not check",
    available: "New version {{version}}",
    title: "Version {{version}} is available",
    current: "Installed now: {{version}}",
    how: "DelphEye downloads the update, installs it and restarts. The journal, quarantine and settings are kept.",
    install: "Update",
    later: "Later",
    downloading: "Downloading… {{value}}%",
    error: "Could not update: {{message}}",
  },
};
