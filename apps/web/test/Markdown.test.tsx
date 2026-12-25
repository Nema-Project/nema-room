import { fireEvent, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { LiveMarkdown, Markdown } from "@/components/Markdown";

describe("Markdown", () => {
  it("renders bold as strong", () => {
    const { container } = render(<Markdown source="**粗**" />);
    expect(container.querySelector("strong")?.textContent).toBe("粗");
  });
  it("shows raw script tags as text", () => {
    const { container } = render(<Markdown source="<script>alert(1)</script>" />);
    expect(container.querySelector("script")).toBeNull();
    expect(container.textContent).toContain("<script>alert(1)</script>");
  });
  it("shows raw img tags as text", () => {
    const { container } = render(<Markdown source="<img src=x onerror=alert(1)>" />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain("<img src=x onerror=alert(1)>");
  });
  it("does not render javascript: links as anchors", () => {
    const { container } = render(<Markdown source="[x](javascript:alert(1))" />);
    expect(container.querySelector("a")).toBeNull();
    expect(container.innerHTML).not.toContain("javascript:");
    expect(container.textContent).toContain("x");
  });
  it("autolinks urls with safe target and rel", () => {
    const { container } = render(<Markdown source="https://docs.google.com/x" />);
    const a = container.querySelector("a")!;
    expect(a.getAttribute("href")).toBe("https://docs.google.com/x");
    expect(a.getAttribute("target")).toBe("_blank");
    expect(a.getAttribute("rel")).toBe("noopener noreferrer");
  });
  it("allows mailto links", () => {
    const { container } = render(<Markdown source="[m](mailto:a@b.co)" />);
    expect(container.querySelector("a")?.getAttribute("href")).toBe("mailto:a@b.co");
  });
  it("renders a work-package marker as an entry button like the other kinds", () => {
    const onOpenEntry = vi.fn();
    const { container } = render(<Markdown source="按 [W-3] 和 [D-12] 来" onOpenEntry={onOpenEntry} />);
    const buttons = [...container.querySelectorAll("button")];
    expect(buttons.map((b) => b.textContent)).toEqual(["[W-3]", "[D-12]"]);
    fireEvent.click(buttons[0]!);
    expect(onOpenEntry).toHaveBeenCalledWith("W-3");
  });
  it("leaves [W-0] and unknown prefixes as text", () => {
    const { container } = render(<Markdown source="[W-0] [X-1]" onOpenEntry={() => {}} />);
    expect(container.querySelector("button")).toBeNull();
    expect(container.textContent).toContain("[W-0] [X-1]");
  });
  it("shows [W-3] as written without onOpenEntry", () => {
    const { container } = render(<Markdown source="[W-3]" />);
    expect(container.querySelector("button")).toBeNull();
    expect(container.textContent).toBe("[W-3]");
  });
});

describe("LiveMarkdown (#407)", () => {
  const blocks = (node: React.ReactNode) => [...render(node).container.querySelector(".md")!.children].map((el) => el.outerHTML);
  const tricky = "See [spec][1] and [D-12].\n\n- a\n\n  more\n- b\n\n  ```js\n  x\n\n  y\n  ```\n\n1. one\n\n2. two\n\n```\n- no\n\n# list\n```\n\n| a | b |\n|---|---|\n| 1 | [t][1] |\n\nTitle\n---\n<b>raw</b>\n\n[1]: https://a.example\n";
  it.each([["one block after another", tricky], ["footnotes", `${tricky}\nNote[^n].\n\n[^n]: text\n\nEnd.\n`]])("ends up as the reply looks, whatever the pieces: %s", (_name, source) => {
    for (const size of [1, 7, source.length]) {
      const { container, rerender } = render(<LiveMarkdown source={source.slice(0, 1)} />);
      for (let end = 1; end < source.length + size; end += size) rerender(<LiveMarkdown source={source.slice(0, end)} />);
      expect([...container.querySelector(".md")!.children].map((el) => el.outerHTML)).toEqual(blocks(<Markdown source={source} />));
      rerender(<LiveMarkdown source="new" />);
      expect(container.textContent).toBe("new");
    }
  });
  it("shows no pipes of a table's header until the table is recognised, and loses no other text (#494)", () => {
    const text = (source: string, writing = true) => render(<LiveMarkdown source={source} writing={writing} />).container.textContent!.trim();
    for (const before of ["", "Intro:\n\n", "Intro:\n"]) {
      const table = `${before}| a | b |\n|---|---|\n| 1 | 2 |\n`;
      for (let end = 1; end <= table.length; end++) expect(text(table.slice(0, end))).not.toContain("|");
      expect(text(table)).toMatch(/a\s*b\s*1\s*2/);
    }
    expect(text("| a | b |\nplain")).toContain("| a | b |");
    expect(text("| a | b |\n\n")).toBe("| a | b |");
    expect(text("a | b")).toBe("a | b");
    expect(text("```\n| a")).toBe("| a");
    expect(text("| a | b |", false)).toBe("| a | b |");
  });
  it("completes unfinished syntax, with the link rules and no raw HTML of a reply", () => {
    expect(blocks(<LiveMarkdown source={"Done.\n\n**bo"} />)).toEqual(["<p>Done.</p>", "<p><strong>bo</strong></p>"]);
    for (const source of ["[text](https://a.exam", "[D-1", "[x](javascript:alert(1))", "<img src=x onerror=alert(1)>", "![al"]) {
      expect(render(<LiveMarkdown source={source} />).container.querySelector("a, img, button")).toBeNull();
    }
  });
});
