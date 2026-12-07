import { describe, expect, it } from "vitest";
import { parseLink } from "../../companion/src/link";

describe("the phone app reads the computer's QR", () => {
  it("reads its own pairing link", () => {
    expect(parseLink("delpheye://pair?h=192.168.50.181,10.0.0.2&p=47811&c=123456")).toEqual({ hosts: ["192.168.50.181", "10.0.0.2"], port: 47811, code: "123456" });
  });

  it("reads the one QR that also downloads the app", () => {
    expect(parseLink("http://192.168.50.181:47811/get?c=695060")).toEqual({ hosts: ["192.168.50.181"], port: 47811, code: "695060" });
    expect(parseLink(" http://10.0.0.5:47811/?x=1&c=000111 ")).toEqual({ hosts: ["10.0.0.5"], port: 47811, code: "000111" });
  });

  it("ignores other QR codes", () => {
    expect(parseLink("https://example.com/get?c=123456")).toBeNull();
    expect(parseLink("http://192.168.1.2:47811/get?c=12")).toBeNull();
    expect(parseLink("http://192.168.1.2:47811/other?c=123456")).toBeNull();
    expect(parseLink("hello")).toBeNull();
  });
});
