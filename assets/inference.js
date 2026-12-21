"use strict";
// Select once per generation so a settings change cannot redirect a later batch.
window.TripAI = {
  connect() {
    if (!TripSettings.enabled()) throw new Error("Choose an AI source in Settings.");
    if (TripSettings.hosted()) {
      return {
        hosted: true,
        request: (task, messages, signal) => fetch("api/ai", {
          method: "POST", headers: Cloud.headers(), body: JSON.stringify({ task, messages }), signal,
        }),
      };
    }
    const key = TripSettings.deepseekKey(), model = TripSettings.model();
    return {
      hosted: false,
      request(task, messages, signal) {
        const chat = task === "chat";
        const options = chat ? { stream: true } : { response_format: { type: "json_object" } };
        const pro = model === "deepseek-v4-pro";
        return fetch("https://api.deepseek.com/chat/completions", {
          method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
          body: JSON.stringify({
            model, messages, ...options,
            max_tokens: chat ? (pro ? 6000 : 1600) : (task === "outline" ? 6000 : 8000),
            ...(pro ? {} : { thinking: { type: "disabled" }, temperature: chat ? 0.4 : 0.6 }),
          }), signal,
        });
      },
    };
  },
};
