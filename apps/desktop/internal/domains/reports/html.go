package reports

import (
	"bytes"
	"html/template"
	"regexp"
	"strings"
)

const htmlStyles = `:root {
  color-scheme: light;
  --ink: #1f2933;
  --muted: #52606d;
  --rule: #d9e2ec;
  --accent: #246b5b;
  --paper: #ffffff;
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: var(--paper); color: var(--ink); }
body {
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC",
    "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  font-size: 14px;
  line-height: 1.65;
  padding: 32px 40px 48px;
}
main { max-width: 920px; margin: 0 auto; }
h1 { font-size: 26px; line-height: 1.25; margin: 0 0 8px; letter-spacing: -0.01em; }
h2 {
  font-size: 18px;
  margin: 32px 0 12px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--rule);
  color: var(--accent);
}
h3 { font-size: 15px; margin: 24px 0 8px; }
p { margin: 0 0 10px; white-space: pre-wrap; }
ul { margin: 0 0 10px; padding-left: 22px; }
li { margin: 0 0 4px; white-space: pre-wrap; }
.generated, .muted { color: var(--muted); font-size: 12px; }
.evidence { color: var(--muted); font-size: 12px; margin-top: 8px; }
.evidence.missing { color: #9b2c2c; }
code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  background: #eef2f6;
  border-radius: 3px;
  padding: 1px 4px;
}
.appendix {
  margin-top: 36px;
  padding-top: 16px;
  border-top: 1px solid var(--rule);
}
section { break-inside: avoid-page; }
@page { margin: 18mm 16mm; }
@media print {
  body { padding: 0; font-size: 12px; }
  h2 { break-after: avoid-page; }
}`

var htmlReportTemplate = template.Must(template.New("report").Parse(`<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{{.Title}}</title>
<style>
{{.Styles}}
</style>
</head>
<body>
<main>
<h1>{{.Title}}</h1>
{{if .HasGeneratedAt}}<p class="generated">生成时间：{{.GeneratedAt}}</p>{{end}}
{{range .Sections}}<section><h2>{{.Heading}}</h2>{{range .Paragraphs}}<p>{{.}}</p>{{end}}{{if .Bullets}}<ul>{{range .Bullets}}<li>{{.}}</li>{{end}}</ul>{{end}}{{if .EvidenceIDs}}<p class="evidence">证据：{{range $i, $id := .EvidenceIDs}}{{if $i}}, {{end}}<code>{{$id}}</code>{{end}}</p>{{end}}{{if .MissingEvidenceIDs}}<p class="evidence missing">缺少证据：{{range $i, $id := .MissingEvidenceIDs}}{{if $i}}, {{end}}<code>{{$id}}</code>{{end}}</p>{{end}}</section>
{{end}}{{if .Evidence}}<section class="appendix"><h3>证据附录</h3><ul>{{range .Evidence}}<li>{{.}}</li>{{end}}</ul></section>
{{end}}</main>
</body>
</html>
`))

var paragraphBreak = regexp.MustCompile("\n{2,}")

func splitParagraphs(content string) []string {
	raw := paragraphBreak.Split(content, -1)
	paragraphs := make([]string, 0, len(raw))
	for _, paragraph := range raw {
		trimmed := strings.TrimSpace(paragraph)
		if trimmed != "" {
			paragraphs = append(paragraphs, trimmed)
		}
	}
	return paragraphs
}

type htmlSectionView struct {
	Heading            string
	Paragraphs         []string
	Bullets            []string
	EvidenceIDs        []string
	MissingEvidenceIDs []string
}

type htmlReportView struct {
	Title          string
	Styles         template.CSS
	HasGeneratedAt bool
	GeneratedAt    string
	Sections       []htmlSectionView
	Evidence       []string
}

// GenerateHtmlReport produces a self-contained HTML report. All user-supplied
// values render through html/template, so they are escaped and no remote
// resources are loaded.
func GenerateHtmlReport(document ReportDocument) (string, error) {
	view := htmlReportView{
		Title:  strings.TrimSpace(document.Title),
		Styles: template.CSS(htmlStyles),
	}
	generatedAt := strings.TrimSpace(document.GeneratedAt)
	if generatedAt != "" {
		view.HasGeneratedAt = true
		view.GeneratedAt = generatedAt
	}

	for _, section := range BuildReportSections(document) {
		paragraphs := []string{}
		if section.Content != "" {
			paragraphs = splitParagraphs(section.Content)
		}
		bullets := section.List
		if bullets == nil {
			bullets = []string{}
		}
		view.Sections = append(view.Sections, htmlSectionView{
			Heading:            section.Heading,
			Paragraphs:         paragraphs,
			Bullets:            bullets,
			EvidenceIDs:        section.EvidenceIDs,
			MissingEvidenceIDs: section.MissingEvidenceIDs,
		})
	}
	for _, entry := range document.Evidence {
		view.Evidence = append(view.Evidence, FormatEvidence(entry))
	}

	var buffer bytes.Buffer
	if err := htmlReportTemplate.Execute(&buffer, view); err != nil {
		return "", err
	}
	return buffer.String(), nil
}
