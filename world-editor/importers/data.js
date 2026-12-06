const DATA_TYPES = ['json', 'csv', 'txt'];

export const dataImporter = {
  id: 'text-data', types: ['data'], extensions: DATA_TYPES,
  settingsSchema: { viewOnly: { type: 'boolean' } },
  defaultSettings() { return { viewOnly: true }; },
  accepts(file, head) {
    const text = new TextDecoder().decode(head instanceof Uint8Array ? head : new Uint8Array(head || []));
    return /\.(json|csv|txt)$/i.test(file?.name || '') && !text.includes('\0');
  },
  group(files) { return files.map((file) => [file]); },
  async import(file) {
    const text = await file.text();
    const ext = file.name.split('.').pop().toLowerCase();
    if (ext === 'json') { try { JSON.parse(text); } catch (error) { throw new Error(`JSON không hợp lệ: ${error.message}`); } }
    return { type: 'data', mimeType: file.type || 'text/plain', byteLength: file.size, format: ext, preview: text.slice(0, 4096), executable: false, settings: { viewOnly: true } };
  },
  analyze(result) { return { format: result.format, previewLength: result.preview.length, executable: false }; },
  thumbnail(result) { return { kind: 'text', format: result.format }; },
  validate(result) { return result?.executable === false ? [] : ['Data Asset phải được đánh dấu chỉ đọc.']; },
  dispose() {},
};
