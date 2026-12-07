/** The texts of "feedback", in every language DelphEye speaks. */
export const uk = {
  feedback: {
    open: "Написати розробнику",
    title: "Відгук розробнику",
    lead: "Ідея, помилка чи просто думка — пиши, прикріплюй знімки екрана або відео. Усе одразу приходить розробнику.",
    kind: { idea: "Ідея", bug: "Помилка", other: "Інше" },
    placeholder: {
      idea: "Що б ти хотів бачити в DelphEye?",
      bug: "Що сталося? Що ти робив перед цим і що мало статися натомість?",
      other: "Твоя думка про DelphEye…",
    },
    contact: "Як із тобою зв'язатися (необов'язково): пошта, Telegram, Discord",
    media: "Фото й відео",
    attach: "Фото чи відео",
    remove: "Прибрати",
    technical: "Додати технічні дані",
    privacy: "Технічні дані — це версія DelphEye, Windows і кінець журналу помилок. Без особистих файлів.",
    send: "Надіслати",
    sending: "Надсилаю…",
    thanks: "Дякую! Відгук надіслано",
    thanksText: "Розробник побачить його вже зараз.",
    close: "Закрити",
    error: {
      tooBig: "Файл більший за 10 МБ — так багато Discord не приймає. Обріж відео або стисни його.",
      tooOften: "Забагато повідомлень поспіль. Спробуй за хвилину.",
      off: "У цій збірці відгуки вимкнені.",
      network: "Немає зв'язку з інтернетом. Спробуй ще раз.",
      other: "Не вдалося надіслати",
    },
  },
};

export const en: typeof uk = {
  feedback: {
    open: "Write to the developer",
    title: "Feedback",
    lead: "An idea, a bug or just a thought — write it, attach screenshots or videos. It reaches the developer right away.",
    kind: { idea: "Idea", bug: "Bug", other: "Other" },
    placeholder: {
      idea: "What would you like to see in DelphEye?",
      bug: "What happened? What did you do before, and what should have happened instead?",
      other: "Your thoughts on DelphEye…",
    },
    contact: "How to reach you (optional): email, Telegram, Discord",
    media: "Photos and videos",
    attach: "Photo or video",
    remove: "Remove",
    technical: "Add technical details",
    privacy: "Technical details are DelphEye's version, Windows and the end of the error log. No personal files.",
    send: "Send",
    sending: "Sending…",
    thanks: "Thank you! Sent",
    thanksText: "The developer will see it right now.",
    close: "Close",
    error: {
      tooBig: "A file is over 10 MB — more than Discord accepts. Trim or compress the video.",
      tooOften: "Too many messages in a row. Try again in a minute.",
      off: "Feedback is switched off in this build.",
      network: "No internet connection. Try again.",
      other: "Could not send",
    },
  },
};
