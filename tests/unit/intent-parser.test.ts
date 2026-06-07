import { describe, it, expect } from "vitest";
import { parseIntent } from "../../src/intent/intent-parser.js";

describe("parseIntent — command recognition", () => {

  it("parses stop commands", () => {
    expect(parseIntent("stop")).toMatchObject({ type: "stop" });
    expect(parseIntent("cancel")).toMatchObject({ type: "stop" });
    expect(parseIntent("be quiet")).toMatchObject({ type: "stop" });
  });

  it("parses read commands", () => {
    expect(parseIntent("read the page")).toMatchObject({ type: "read_page" });
    expect(parseIntent("read everything")).toMatchObject({ type: "read_page" });
    expect(parseIntent("read heading")).toMatchObject({ type: "read_heading" });
    expect(parseIntent("read the selection")).toMatchObject({ type: "read_selection" });
  });

  it("parses scroll commands — exact", () => {
    expect(parseIntent("scroll down")).toMatchObject({ type: "scroll", direction: "down" });
    expect(parseIntent("scroll up")).toMatchObject({ type: "scroll", direction: "up" });
    expect(parseIntent("scroll to the top")).toMatchObject({ type: "scroll", direction: "top" });
    expect(parseIntent("scroll to bottom")).toMatchObject({ type: "scroll", direction: "bottom" });
  });

  it("parses scroll commands — aliases", () => {
    expect(parseIntent("go down")).toMatchObject({ type: "scroll", direction: "down" });
    expect(parseIntent("go up")).toMatchObject({ type: "scroll", direction: "up" });
    expect(parseIntent("move down")).toMatchObject({ type: "scroll", direction: "down" });
    expect(parseIntent("page down")).toMatchObject({ type: "scroll", direction: "down" });
    expect(parseIntent("go to the top")).toMatchObject({ type: "scroll", direction: "top" });
    expect(parseIntent("go to the bottom")).toMatchObject({ type: "scroll", direction: "bottom" });
  });

  it("parses scroll commands — fuzzy (extra words)", () => {
    expect(parseIntent("put it scroll down")).toMatchObject({ type: "scroll", direction: "down" });
    expect(parseIntent("can you scroll down please")).toMatchObject({ type: "scroll", direction: "down" });
    expect(parseIntent("I want to go down")).toMatchObject({ type: "scroll", direction: "down" });
  });

  it("collapses repeated commands", () => {
    expect(parseIntent("go down, go down, go down")).toMatchObject({ type: "scroll", direction: "down" });
    expect(parseIntent("scroll down scroll down scroll down")).toMatchObject({ type: "scroll", direction: "down" });
  });

  it("parses navigation commands", () => {
    expect(parseIntent("go back")).toMatchObject({ type: "go_back" });
    expect(parseIntent("go forward")).toMatchObject({ type: "go_forward" });
  });

  it("parses focus commands with optional role", () => {
    expect(parseIntent("next")).toMatchObject({ type: "focus_next" });
    expect(parseIntent("next button")).toMatchObject({ type: "focus_next", role: "button" });
    expect(parseIntent("previous heading")).toMatchObject({ type: "focus_prev", role: "heading" });
    expect(parseIntent("next link")).toMatchObject({ type: "focus_next", role: "link" });
  });

  it("parses click commands", () => {
    expect(parseIntent("click login")).toMatchObject({ type: "click", target: "login" });
    expect(parseIntent("press submit button")).toMatchObject({ type: "click", target: "submit button" });
    expect(parseIntent("tap sign in")).toMatchObject({ type: "click", target: "sign in" });
  });

  it("parses follow link commands", () => {
    expect(parseIntent("open about us")).toMatchObject({ type: "follow_link", label: "about us" });
    expect(parseIntent("go to settings")).toMatchObject({ type: "follow_link", label: "settings" });
  });

  it("returns unknown for unrecognised transcripts", () => {
    const result = parseIntent("what is the meaning of life");
    expect(result).toMatchObject({ type: "unknown" });
  });

  it("is case-insensitive and trims punctuation", () => {
    expect(parseIntent("STOP!")).toMatchObject({ type: "stop" });
    expect(parseIntent("Scroll Down.")).toMatchObject({ type: "scroll", direction: "down" });
    expect(parseIntent("GO DOWN,")).toMatchObject({ type: "scroll", direction: "down" });
  });
});
