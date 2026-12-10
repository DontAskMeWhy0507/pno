/** @type {import("prettier").Config} */
module.exports = {
  endOfLine: "auto",
  importOrder: [
    "^@pno/(.*)$",
    "^@trpc/(.*)$",
    "^@chakra-ui/(.*)$",
    "^@tabler/icons-react$",
    "^~/(.*)$",
    "^[./]",
  ],
  importOrderSeparation: true,
  importOrderSortSpecifiers: true,
  importOrderParserPlugins: ["typescript", "jsx", "importAssertions"],
  plugins: [
    "@trivago/prettier-plugin-sort-imports",
    "prettier-plugin-tailwindcss",
  ],
};
