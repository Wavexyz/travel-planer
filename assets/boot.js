"use strict";
try {
  await Cloud.initialize();
  for (const name of ["google", "settings", "inference", "routing", "maps", "app", "editor", "assistant", "generator", "onboarding"]) {
    await import("./" + name + ".js");
  }
  document.body.classList.remove("starting");
  document.querySelector("#startup").remove();
} catch {
  document.querySelector("#startup").textContent = "Could not load the planner. Reload to try again. Your saved trips have not been cleared.";
}
