import { afterEach, describe, expect, it } from "vitest";
import { clearLandingKickoff, readLandingKickoff, saveLandingKickoff } from "./landing-kickoff";

afterEach(() => clearLandingKickoff());

describe("запрос с главной до входа", () => {
  it("сохраняет текст и формат и читает их обратно", () => {
    saveLandingKickoff("  Сделай сайт кофейни  ", "Сайт");
    const kickoff = readLandingKickoff();
    expect(kickoff?.prompt).toBe("Сделай сайт кофейни");
    expect(kickoff?.kind).toBe("Сайт");
  });

  it("пустой запрос не сохраняется", () => {
    saveLandingKickoff("   ");
    expect(readLandingKickoff()).toBeNull();
  });

  it("запись старше суток не запускает проект", () => {
    localStorage.setItem("webnestdev.landingKickoff", JSON.stringify({
      prompt: "Старая идея",
      createdAt: Date.now() - 25 * 60 * 60 * 1000,
    }));
    expect(readLandingKickoff()).toBeNull();
    expect(localStorage.getItem("webnestdev.landingKickoff")).toBeNull();
  });
});
