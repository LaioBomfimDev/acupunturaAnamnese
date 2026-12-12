// ============================================================
// Documentos e assinaturas — baixar um arquivo que já está na memória da
// página (PDF original, PDF assinado, relatório de evidências, planilha).
// Só navegador: nada é guardado no aparelho além do arquivo que a pessoa
// pede, e o endereço temporário é liberado logo depois.
// ============================================================

/** Baixa `data` (bytes ou texto) com o nome e o tipo dados. */
export function downloadEsignFile(data, fileName, mime = 'application/pdf') {
  const url = URL.createObjectURL(new Blob([data], { type: mime }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName || 'documento.pdf';
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/** Nome seguro de arquivo: sem pasta, sem caractere que o sistema recusa, com a extensão. */
export function safeEsignFileName(name, extension = '.pdf') {
  // Sem regex de caractere de controle (no-control-regex): filtra pelo código.
  const base = [...String(name ?? '')]
    .map(char => (char.charCodeAt(0) < 32 || '\\/:*?"<>|'.includes(char) ? ' ' : char))
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  const clean = base || 'documento';
  return clean.toLowerCase().endsWith(extension) ? clean : `${clean}${extension}`;
}
