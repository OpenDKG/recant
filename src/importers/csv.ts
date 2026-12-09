/**
 * Small RFC 4180 CSV splitter: quoted fields, doubled quotes, and newlines
 * inside quotes. It keeps state between chunks so a large CSV can be streamed
 * without loading the file into memory.
 */
export class CsvSplitter {
	private row: string[] = [];
	private field = '';
	private inQuotes = false;
	private started = false;
	private ignoreLF = false;

	/** Push one text chunk; returns every row that is complete after it. */
	push(text: string): string[][] {
		const rows: string[][] = [];
		for (let i = 0; i < text.length; i++) {
			const ch = text[i]!;
			if (!this.started && ch === '\uFEFF') {
				this.started = true;
				continue;
			}
			this.started = true;
			if (this.ignoreLF) {
				this.ignoreLF = false;
				if (ch === '\n') continue;
			}
			if (this.inQuotes) {
				if (ch === '"') {
					if (text[i + 1] === '"') {
						this.field += '"';
						i++;
					} else {
						this.inQuotes = false;
					}
				} else {
					this.field += ch;
				}
				continue;
			}
			if (ch === '"' && this.field.length === 0) {
				this.inQuotes = true;
			} else if (ch === ',') {
				this.row.push(this.field);
				this.field = '';
			} else if (ch === '\n' || ch === '\r') {
				if (ch === '\r') this.ignoreLF = true;
				this.row.push(this.field);
				this.field = '';
				if (this.row.some((f) => f.length > 0)) rows.push(this.row);
				this.row = [];
			} else {
				this.field += ch;
			}
		}
		return rows;
	}

	/** Flush the final row when the input does not end with a newline. */
	end(): string[][] {
		const rows: string[][] = [];
		if (this.field.length > 0 || this.row.length > 0) {
			this.row.push(this.field);
			if (this.row.some((f) => f.length > 0)) rows.push(this.row);
			this.row = [];
			this.field = '';
		}
		return rows;
	}
}

export function rowsToObjects(rows: string[][]): Record<string, string>[] {
	const [header, ...body] = rows;
	if (!header) return [];
	const keys = header.map((h) => h.trim());
	return body.map((cells) => Object.fromEntries(keys.map((k, i) => [k, (cells[i] ?? '').trim()])));
}

export function parseCsv(text: string): Record<string, string>[] {
	const splitter = new CsvSplitter();
	return rowsToObjects([...splitter.push(text), ...splitter.end()]);
}

/** Stream records one at a time; the whole file is never buffered. */
export async function* parseCsvStream(
	chunks: AsyncIterable<string | Buffer> | Iterable<string | Buffer>,
): AsyncGenerator<Record<string, string>> {
	const splitter = new CsvSplitter();
	let header: string[] | undefined;
	for await (const chunk of chunks) {
		const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
		for (const row of splitter.push(text)) {
			if (!header) {
				header = row.map((h) => h.trim());
				continue;
			}
			yield Object.fromEntries(header.map((k, i) => [k, (row[i] ?? '').trim()]));
		}
	}
	for (const row of splitter.end()) {
		if (!header) {
			header = row.map((h) => h.trim());
			continue;
		}
		yield Object.fromEntries(header.map((k, i) => [k, (row[i] ?? '').trim()]));
	}
}
