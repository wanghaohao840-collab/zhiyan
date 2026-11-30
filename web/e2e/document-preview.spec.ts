import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import type { Locator, Page } from "@playwright/test";

import { expect, notesTest as test, registerUser, uniqueUsername } from "./fixtures";
import { resolveRequiredPythonExecutable } from "./python-runtime";

test.use({ channel: "chromium" });

const fixtureScript = `
import base64
import io
import json
from docx import Document
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

docx = Document()
docx.add_paragraph("甲😀目标校验𝐀末尾。")
docx_bytes = io.BytesIO()
docx.save(docx_bytes)

pdf = PdfWriter()
for line in ("Opening page", "Preview target"):
    page = pdf.add_blank_page(480, 640)
    font = DictionaryObject({
        NameObject("/Type"): NameObject("/Font"),
        NameObject("/Subtype"): NameObject("/Type1"),
        NameObject("/BaseFont"): NameObject("/Helvetica"),
    })
    page[NameObject("/Resources")] = DictionaryObject({
        NameObject("/Font"): DictionaryObject({NameObject("/F1"): font}),
    })
    stream = DecodedStreamObject()
    stream.set_data(f"BT /F1 18 Tf 60 530 Td ({line}) Tj ET".encode("ascii"))
    page[NameObject("/Contents")] = pdf._add_object(stream)
pdf_bytes = io.BytesIO()
pdf.write(pdf_bytes)
print(json.dumps([base64.b64encode(file.getvalue()).decode("ascii")
                  for file in (docx_bytes, pdf_bytes)]))
`;

function sourceFixtures() {
  const repo = resolve(import.meta.dirname, "../..");
  const python = resolveRequiredPythonExecutable(repo);
  const [docx, pdf] = JSON.parse(
    execFileSync(python, ["-X", "utf8", "-c", fixtureScript], { encoding: "utf8", windowsHide: true }),
  ) as [string, string];
  return [
    { name: "原文验证.md", mimeType: "text/markdown", buffer: Buffer.from("甲😀知识原文𝐀末尾。") },
    { name: "片段验证.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: Buffer.from(docx, "base64") },
    { name: "预览验证.pdf", mimeType: "application/pdf", buffer: Buffer.from(pdf, "base64") },
  ];
}

async function checkContext(page: Page, trigger: Locator, surface: Locator) {
  const received = page.waitForResponse((response) => response.url().includes("/chunks/"));
  await trigger.click();
  const response = await received;
  expect(response.status()).toBe(200);
  const result = await response.json();
  const highlight = surface.locator(".document-preview mark");
  expect(result.content).toContain("😀");
  await expect(highlight).toHaveText(result.content);
  await expect(surface.locator(".document-preview__excerpt")).toHaveText(result.context_text);
}

test("document and citation previews use real files and Unicode chunk offsets", async ({ appUrl, page }, testInfo) => {
  test.slow();
  const [markdown, docx, pdf] = sourceFixtures();
  await registerUser(page, appUrl, uniqueUsername("preview"));
  await page.goto(`${appUrl}/documents`);
  await page.locator(".document-toolbar").getByRole("button", { name: "导入文档" }).click();
  await page.getByLabel("选择文档").setInputFiles([markdown, docx, pdf]);
  await page.getByRole("button", { name: "开始导入" }).click();

  const markdownTrigger = page.getByRole("button", { name: `预览 ${markdown.name}` });
  const pdfTrigger = page.getByRole("button", { name: `预览 ${pdf.name}` });
  await expect(markdownTrigger).toBeVisible({ timeout: 30_000 });
  await expect(pdfTrigger).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("listitem", { name: docx.name })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: `预览 ${docx.name}` })).toHaveCount(0);

  const drawer = page.getByRole("dialog", { name: "文档预览" });
  await markdownTrigger.click();
  await expect(drawer.frameLocator("iframe").locator("body")).toHaveText(markdown.buffer.toString());
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
  await expect(markdownTrigger).toBeFocused();

  const originalPdf = page.waitForResponse((response) =>
    response.url().endsWith("/content") && response.request().method() === "GET",
  );
  await pdfTrigger.click();
  const pdfResponse = await originalPdf;
  expect(pdfResponse.headers()["content-type"]).toBe("application/pdf");
  expect(pdfResponse.ok()).toBe(true);
  const pdfBytes = await page.request.get(pdfResponse.url());
  expect(pdfBytes.ok()).toBe(true);
  expect((await pdfBytes.body()).equals(pdf.buffer)).toBe(true);
  const pdfPath = new URL(pdfResponse.url()).pathname;
  await expect(drawer.locator("iframe")).toHaveAttribute("src", pdfPath);
  await expect.poll(async () => {
    const pdfFrames = page.frames().filter((frame) => frame.url() === pdfResponse.url());
    const rendered = await Promise.all(pdfFrames.map((frame) => frame.locator("#sizer").evaluateAll(
      (elements) => elements.some((element) => element.getBoundingClientRect().height > 0),
    ).catch(() => false)));
    return rendered.some(Boolean);
  }).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("document-preview-pdf.png") });
  await expect(drawer.getByRole("link", { name: "在新标签页打开原文" })).toHaveAttribute("href", pdfPath);
  await drawer.getByRole("button", { name: "关闭文档预览" }).click();

  await page.goto(`${appUrl}/search`);
  await page.getByRole("checkbox", { name: docx.name }).check();
  await page.getByLabel("你想从这些资料中找到什么？").fill("目标校验");
  await page.getByRole("button", { name: "检索证据" }).click();
  await page.getByRole("button", { name: `查看来源 1：${docx.name}` }).click();
  const detail = page.getByRole("dialog", { name: "来源详情" });
  await checkContext(page, detail.getByRole("button", { name: "查看上下文" }), detail);
  await expect(detail.getByRole("button", { name: "原文", exact: true })).toHaveCount(0);
  await expect(detail.locator("iframe")).toHaveCount(0);
  await page.keyboard.press("Escape");

  await page.goto(`${appUrl}/documents`);
  await page.getByRole("listitem", { name: markdown.name }).getByRole("button", { name: "开始问答" }).click();
  await page.getByRole("dialog", { name: "新建对话" }).getByRole("button", { name: "创建对话" }).click();
  await page.getByLabel("向这些文档提问").fill("[preview] 知识原文讲了什么？");
  await page.getByRole("button", { name: "发送" }).click();
  await page.getByRole("button", { name: "引用 1", exact: true }).click();
  const contextTrigger = page.getByRole("button", { name: "查看上下文" }).filter({ visible: true });
  await checkContext(page, contextTrigger, drawer);
  await expect(drawer.getByRole("button", { name: "关闭文档预览" })).toBeFocused();
  const size = await page.evaluate(() => ({ width: document.documentElement.clientWidth, content: document.documentElement.scrollWidth }));
  expect(size.content).toBeLessThanOrEqual(size.width + 1);
  await page.screenshot({ path: testInfo.outputPath("document-preview-context.png") });
  await drawer.getByRole("button", { name: "原文", exact: true }).click();
  await expect(drawer.frameLocator("iframe").locator("body")).toHaveText(markdown.buffer.toString());
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
  await expect(contextTrigger).toBeVisible();
});
