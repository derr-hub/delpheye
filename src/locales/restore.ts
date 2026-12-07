/** The texts of "restore", in every language DelphEye speaks. */
export const uk = {
  restore: {
    title: "Точки відновлення Windows",
    lead: "Знімок системи, до якого Windows може повернутися, якщо після змін щось піде не так. Твої файли він не зачіпає.",
    auto: "Створювати перед великими змінами",
    autoText: "Перед очищенням і встановленням оновлень DelphEye спершу просить Windows зробити точку відновлення.",
    create: "Створити зараз",
    creating: "Створюю… (до хвилини)",
    none: "Точок відновлення ще немає.",
    needAdmin: "Windows дозволяє створювати й показувати точки відновлення лише з правами адміністратора.",
    asAdmin: "Перезапустити як адміністратор",
    protectionOff: "Захист системи вимкнено — Windows не робить точок відновлення. Увімкни його для диска C:.",
    openSettings: "Відкрити налаштування",
    howBack: "Повернутися: Пуск → «Створення точки відновлення» → «Відновлення системи…».",
    result: {
      created: "Точку відновлення створено",
      skipped: "Windows пропустила: точка вже є за останню добу",
      "need-admin": "Потрібні права адміністратора",
      "protection-off": "Захист системи вимкнено",
    },
  },
};

export const en: typeof uk = {
  restore: {
    title: "Windows restore points",
    lead: "A snapshot of the system Windows can go back to if something goes wrong after a change. Your files are not touched.",
    auto: "Make one before big changes",
    autoText: "Before a cleanup or installing updates, DelphEye first asks Windows for a restore point.",
    create: "Create now",
    creating: "Creating… (up to a minute)",
    none: "No restore points yet.",
    needAdmin: "Windows lets only administrators create and list restore points.",
    asAdmin: "Restart as administrator",
    protectionOff: "System Protection is off — Windows makes no restore points. Turn it on for drive C:.",
    openSettings: "Open settings",
    howBack: "To go back: Start → \"Create a restore point\" → \"System Restore…\".",
    result: {
      created: "Restore point created",
      skipped: "Windows skipped it: there is already one from the last day",
      "need-admin": "Administrator rights needed",
      "protection-off": "System Protection is off",
    },
  },
};
