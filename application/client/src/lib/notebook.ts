interface Cell {
    cell_type?: string;
    source?: string | string[];
    outputs?: {
        output_type?: string;
        text?: string | string[];
        data?: Record<string, string | string[]>;
        ename?: string;
        evalue?: string;
    }[];
}

const join = (v: string | string[] | undefined): string =>
    Array.isArray(v) ? v.join('') : (v ?? '');
const esc = (s: string): string =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Jupyter notebook as HTML: markdown cells rendered, code cells and their text and image outputs in order. The caller sanitizes. */
export async function notebookHtml(json: string): Promise<string> {
    const { marked } = await import('marked');
    const cells: Cell[] = (JSON.parse(json) as { cells?: Cell[] }).cells ?? [];
    const parts: string[] = [];
    for (const c of cells) {
        const src = join(c.source);
        if (c.cell_type === 'markdown') {
            parts.push(await marked.parse(src));
            continue;
        }
        parts.push(`<pre><code>${esc(src)}</code></pre>`);
        for (const o of c.outputs ?? []) {
            const png = join(o.data?.['image/png']).replace(/\s/g, '');
            if (png) parts.push(`<img alt="Cell output" src="data:image/png;base64,${png}">`);
            else {
                const text =
                    join(o.text) ||
                    join(o.data?.['text/plain']) ||
                    (o.ename ? `${o.ename}: ${o.evalue ?? ''}` : '');
                if (text) parts.push(`<pre class="muted"><code>${esc(text)}</code></pre>`);
            }
        }
    }
    return parts.join('\n');
}
