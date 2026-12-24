#!/bin/sh
# Trae los papeles en PDF desde el ERP (repo smc). Uso: tools/santoro-pdf.sh ../smc
set -e
SMC="${1:-../smc}"; OUT="$(cd "$(dirname "$0")/.." && pwd)/src/santoro-pdf.js"
cd "$SMC"
printf '%s\n' "export { requestPdf } from './src/erp/pdf/request'; export { pdfImage, renderPdf } from './src/erp/pdf/engine'; export { giftPaper } from './src/erp/pdf/gift';" | npx esbuild --bundle --format=iife --global-name=SANTORO_PDF --minify --charset=utf8 --target=es2022 --loader=ts --outfile="$OUT"
