import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const locales = ['en', 'fr', 'de', 'nl', 'pl', 'es', 'it', 'pt', 'el'];
const slugs = ['vinted-description-template', 'vinted-listing-checklist', 'vinted-photo-to-listing'];
const titles = new Set();
const headings = new Set();
const directory = path.join(root, 'src/i18n/listing-guides');
const files = existsSync(directory) ? readdirSync(directory).filter(name => name.endsWith('.json')) : [];
assert.equal(files.length, locales.length, 'Each supported site language needs a real translation');
const text = (value, label) => assert.ok(typeof value === 'string' && value.trim().length > 0, `${label} must contain text`);
for (const locale of locales) {
  const copy = JSON.parse(readFileSync(path.join(directory, `${locale}.json`), 'utf8'));
  assert.deepEqual(Object.keys(copy.pages).sort(), [...slugs].sort(), `${locale}: exactly three distinct pages`);
  for (const key of ['resources', 'home', 'answer', 'contents', 'examples', 'exampleNote', 'copy', 'copied', 'copyError', 'checks', 'progress', 'faq', 'related', 'ctaTitle', 'ctaBody', 'freeNote', 'setup', 'setupNote', 'photoCaption']) text(copy.ui[key], `${locale}.${key}`);
  for (const key of ['phoneQuestion', 'phoneBody', 'orionLabel', 'extensionAction', 'webAction', 'webDetail', 'extensionDetail', 'workflow', 'workflowPhotosBody', 'workflowReview', 'workflowReviewBody']) text(copy.ui[key], `${locale}.${key}`);
  assert.ok(copy.ui.progress.includes('{done}') && copy.ui.progress.includes('{total}'), `${locale}: progress placeholders`);
  for (const slug of slugs) {
    const page = copy.pages[slug];
    for (const key of ['title', 'description', 'heading', 'answer']) text(page[key], `${locale}/${slug}.${key}`);
    assert.ok(page.title.length <= 80, `${locale}/${slug}: title too long`);
    assert.ok(page.description.length >= 80 && page.description.length <= 180, `${locale}/${slug}: description length ${page.description.length}`);
    assert.ok(!titles.has(page.title), `Duplicate title: ${page.title}`);
    assert.ok(!headings.has(page.heading), `Untranslated heading: ${page.heading}`);
    titles.add(page.title);
    headings.add(page.heading);
    assert.equal(page.sections.length, 3, `${locale}/${slug}: three useful sections`);
    page.sections.forEach((section, index) => {
      text(section.heading, `${locale}/${slug}: section ${index}`);
      text(section.body, `${locale}/${slug}: section ${index} body`);
    });
    if (slug === 'vinted-photo-to-listing') assert.equal(page.checks.length, 0, `${locale}/${slug}: the photo guide uses a simple workflow`);
    else assert.ok(page.checks.length >= 5, `${locale}/${slug}: a practical checklist`);
    page.checks.forEach(check => text(check, `${locale}/${slug}: checklist item`));
    assert.equal(page.faq.length, slug === 'vinted-photo-to-listing' ? 4 : 3, `${locale}/${slug}: complete FAQ including the phone workflow`);
    page.faq.forEach(item => {
      text(item.question, `${locale}/${slug}: FAQ question`);
      text(item.answer, `${locale}/${slug}: FAQ answer`);
    });
    if (slug === 'vinted-description-template') {
      assert.equal(page.examples.length, 3, `${locale}: three copyable templates`);
      page.examples.forEach(example => {
        text(example.label, `${locale}: template label`);
        assert.ok(example.text.includes('[') && example.text.includes(']'), `${locale}: templates must show placeholders, not pretend to know the item`);
      });
    }
  }
}
for (const file of [...slugs.flatMap(slug => [`src/pages/${slug}.astro`, `src/pages/[lang]/${slug}.astro`]), 'src/components/ListingGuide.astro', 'src/components/ListingGuideLinks.astro', 'src/i18n/listingGuides.ts']) assert.ok(existsSync(path.join(root, file)), `Missing implementation: ${file}`);

if (process.argv.includes('--built')) {
  const origin = 'https://autolister.app';
  const sitemapFiles = readdirSync(path.join(root, 'dist')).filter(file => /^sitemap-\d+\.xml$/.test(file));
  assert.ok(sitemapFiles.length > 0, 'Built sitemap missing');
  const sitemap = sitemapFiles.map(file => readFileSync(path.join(root, 'dist', file), 'utf8')).join('\n');
  for (const locale of locales) {
    const copy = JSON.parse(readFileSync(path.join(directory, `${locale}.json`), 'utf8'));
    const prefix = locale === 'en' ? '' : `/${locale}`;
    const homepage = readFileSync(path.join(root, 'dist', locale === 'en' ? 'home-default' : prefix, 'index.html'), 'utf8');
    for (const slug of slugs) {
      const url = `${origin}${prefix}/${slug}`;
      const file = path.join(root, 'dist', prefix, slug, 'index.html');
      assert.ok(existsSync(file), `Missing built route: ${url}`);
      const html = readFileSync(file, 'utf8');
      const generatorLinks = html.match(/<a\b[^>]*href="\/vinted-description-generator"[^>]*>/g) ?? [];
      const linksToGenerator = locale === 'en' && ['vinted-description-template', 'vinted-photo-to-listing'].includes(slug);
      assert.equal(generatorLinks.length, linksToGenerator ? 1 : 0, `${url}: unexpected generator link count`);
      if (linksToGenerator) {
        const linkIndex = html.indexOf(generatorLinks[0]);
        assert.ok(linkIndex > html.indexOf('id="guide"') && linkIndex < html.indexOf('id="faq"'), `${url}: keep the generator link in the guide text`);
        assert.ok(!generatorLinks[0].includes('data-track-event'), `${url}: a guide link is not an app conversion`);
      }
      assert.match(html, new RegExp(`<html[^>]+lang="${locale}"`), `${url}: HTML language`);
      assert.equal((html.match(/<h1(?:\s|>)/g) || []).length, 1, `${url}: one H1`);
      assert.ok(html.includes(`rel="canonical" href="${url}"`), `${url}: self canonical`);
      assert.ok(!/name="robots"[^>]*noindex/.test(html), `${url}: unexpected noindex`);
      for (const alternate of [...locales, 'x-default']) {
        const altPrefix = alternate === 'en' || alternate === 'x-default' ? '' : `/${alternate}`;
        assert.ok(html.includes(`hreflang="${alternate}" href="${origin}${altPrefix}/${slug}"`), `${url}: missing alternate ${alternate}`);
      }
      const schemas = [...html.matchAll(/<script\b[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)].map(match => JSON.parse(match[1]));
      const applications = schemas.flatMap(schema => schema['@graph'] || [schema]);
      const webApp = applications.find(item => item['@type'] === 'WebApplication');
      assert.ok(webApp, `${url}: missing web application structured data`);
      assert.ok(!webApp.aggregateRating, `${url}: extension ratings must not be assigned to the web app`);
      const hasExample = slug === 'vinted-description-template' && ['en', 'pl', 'es', 'it'].includes(locale);
      const ref = 'template_photo_' + locale;
      const webPath = hasExample ? '/app?ref=' + ref + '&lang=' + locale : '/app?lang=' + locale;
      const webLinks = [...html.matchAll(/<a\b[^>]*data-track-event="web_app_click"[^>]*>/g)]
        .map(match => match[0].replace(/&(?:amp|#38);/g, '&'));
      const entry = webLinks.find(tag => tag.includes('href="' + webPath + '"'));
      assert.ok(entry, `${url}: accessible phone workflow entry with original language and no tracking overrides`);
      assert.equal(html.includes('<textarea id="sample-editor"'), hasExample, `${url}: editor scope`);
      if (hasExample) {
        assert.ok(entry.includes('data-track-context="' + ref + '"'), `${url}: placement and app reference agree`);
        assert.match(html, /<textarea[^>]+data-sample-editor[^>]*>[^<]+Polo Ralph Lauren[^<]+<\/textarea>/, `${url}: rendered example without JS`);
        assert.ok(html.includes('href="#templates"') && html.includes('id="templates"'), `${url}: jump to blank templates`);
        assert.equal((html.match(/data-copy-template="/g) || []).length, 3, `${url}: original templates`);
      }
      assert.ok(html.includes('href="/vinted-extension-iphone-orion"'), `${url}: retain an explicit iPhone extension path`);
      assert.equal(/<section\b[^>]*\bdata-listing-checklist(?:\s|=|>)/.test(html), slug !== 'vinted-photo-to-listing', `${url}: interactive checklist belongs on checklist/template pages only`);
      const graph = schemas.find(schema => Array.isArray(schema['@graph']))?.['@graph'];
      assert.ok(graph, `${url}: page-specific structured data`);
      assert.equal(graph.find(item => item['@type'] === 'WebPage')?.url, url);
      const faq = graph.find(item => item['@type'] === 'FAQPage');
      assert.deepEqual(faq.mainEntity.map(item => ({ question: item.name, answer: item.acceptedAnswer.text })), copy.pages[slug].faq, `${url}: schema must match visible FAQ copy`);
      assert.ok(sitemap.includes('<loc>' + url + '</loc>'), url + ': canonical URL missing from sitemap');
      assert.ok(homepage.includes(`href="${prefix}/${slug}"`), `${url}: orphaned from localized home`);
      assert.ok(html.includes('data-track-event="chrome_store_click"'), `${url}: missing conversion tracking`);
    }
  }
  for (const route of ['home-default/index.html', 'home-us/index.html', 'support/index.html', 'vinted-description-generator/index.html', 'vinted-chatgpt-guide/index.html', 'vinted-extension-iphone-orion/index.html', 'welcome/en/index.html']) {
    const html = readFileSync(path.join(root, 'dist', route), 'utf8');
    const schemas = [...html.matchAll(/<script\b[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)].map(match => JSON.parse(match[1]));
    const applications = schemas.flatMap(schema => schema['@graph'] || [schema]);
    const webApp = applications.find(item => item['@type'] === 'WebApplication');
    assert.equal(Boolean(webApp), !route.startsWith('welcome/'), `${route}: web app schema must follow the visible product explanation`);
    if (webApp) {
      assert.equal(webApp.url, `${origin}/app`);
      assert.ok(!webApp.aggregateRating, `${route}: do not transfer Chrome ratings to the web app`);
      assert.ok(html.includes('href="/app'), `${route}: visible app entry`);
    }
    const extension = applications.find(item => item['@id'] === `${origin}/#browser-extension`);
    assert.ok(extension?.url.startsWith('https://chromewebstore.google.com/'), `${route}: retain the separate extension entity`);
    assert.ok(!extension.aggregateRating, `${route}: no unverified site-wide rating`);
    assert.notEqual(extension.operatingSystem, 'Chrome', `${route}: browsers are not operating systems`);
    assert.ok(extension.softwareRequirements?.includes('Orion'), `${route}: describe the supported iPhone extension browser`);
  }
}
console.log(`Verified ${slugs.length * locales.length} translated listing guides${process.argv.includes('--built') ? ', rendered HTML, hreflang, JSON-LD, internal links and sitemap' : ' and source contracts'}.`);
