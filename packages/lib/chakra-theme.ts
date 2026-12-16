import {
  type ChakraProps,
  type ChakraTheme,
  defineStyle,
  defineStyleConfig,
  extendTheme,
} from "@chakra-ui/react";
import { type StyleFunctionProps, cssVar, mode } from "@chakra-ui/theme-tools";

// Deployment fix (2026-11-01): next/font/google crashes this app's
// production build on Vercel — its loader throws
// "Cannot read properties of null (reading '1')" parsing the font file URL
// from the fetched Google Fonts CSS. The fonts are therefore loaded with a
// plain <link> in apps/next/src/pages/_document.tsx and referenced by family
// name here. Only .style.fontFamily (theme + components) and .variable
// (_document body class) are consumed anywhere in the app, and the
// --font-* CSS variables are never referenced.
export const outfit = {
  style: { fontFamily: "'Plus Jakarta Sans', 'Open Sans', system-ui, sans-serif" },
  variable: "font-outfit",
};
export const openSans = {
  style: { fontFamily: "'Open Sans', sans-serif" },
  variable: "font-open-sans",
};

export const config = { initialColorMode: "light", useSystemColorMode: false };

export const fonts = {
  heading: outfit.style.fontFamily,
  body: openSans.style.fontFamily,
  mono: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
};

export const colors = {
  blue: {
    50: "#e0edff",
    100: "#b0caff",
    200: "#7ea6ff",
    300: "#4b83ff",
    400: "#1a5fff",
    500: "#0042da",
    600: "#0036b4",
    700: "#002782",
    800: "#001751",
    900: "#1a202c",
  },
  orange: {
    50: "#fff1da",
    100: "#ffd7ae",
    200: "#ffbf7d",
    300: "#ffa54c",
    400: "#ff8b1a",
    500: "#e67200",
    600: "#b45800",
    700: "#813e00",
    800: "#4f2500",
    900: "#200b00",
  },
  yellow: {
    50: "#fff9da",
    100: "#ffedad",
    200: "#ffe17d",
    300: "#ffd54b",
    400: "#ffc91a",
    500: "#e6b000",
    600: "#b38800",
    700: "#806200",
    800: "#4e3a00",
    900: "#1d1400",
  },
  gray: {
    750: "#242C3A",
    850: "#191D28",
    1000: "#171923",
  },
};

const $startColor = cssVar("skeleton-start-color");
const $endColor = cssVar("skeleton-end-color");

const card = defineStyle({
  [$startColor.variable]: "colors.white",
  [$endColor.variable]: "colors.white",
  _dark: {
    [$startColor.variable]: "colors.gray.700",
    [$endColor.variable]: "colors.gray.700",
  },
  opacity: 1,
});
const refined = defineStyle({
  [$startColor.variable]: "colors.gray.100",
  [$endColor.variable]: "colors.gray.400",
  _dark: {
    [$startColor.variable]: "colors.gray.750",
    [$endColor.variable]: "colors.gray.500",
  },
  opacity: 0.7,
});

const skeletonTheme = defineStyleConfig({
  variants: { card, refined },
});

export const components = {
  Button: {
    baseStyle: {
      transitionProperty: "common",
      transitionDuration: "150ms",
      _focusVisible: {
        boxShadow: "0 0 0 3px rgba(66, 153, 225, 0.55)",
      },
      _active: {
        transform: "scale(0.98)",
      },
    },
    defaultProps: {
      colorScheme: "blue",
    },
    variants: {
      outline: ({ colorMode, colorScheme }: StyleFunctionProps) => ({
        borderRadius: "lg",
        borderColor:
          colorScheme !== "red"
            ? colorMode == "light"
              ? "gray.300"
              : "gray.600"
            : undefined,
      }),
      ghost: () => ({
        borderRadius: "lg",
      }),
      solid: ({ colorScheme = "blue", colorMode }: StyleFunctionProps) => {
        if (colorScheme === "blue") {
          return {
            bg: "blue.400",
            borderRadius: "lg",
            color: "white",
            shadow: "inset 0 1px 0 0 rgb(255 255 255/.2)",
            _hover: {
              bg: "blue.300",
              _disabled: {
                bg: "blue.400",
              },
            },
          };
        }
        if (colorScheme === "gray") {
          const bg = colorMode === "light" ? "gray.100" : "whiteAlpha.200";
          return {
            bg,
            borderRadius: "lg",
            color: colorMode === "light" ? "gray.800" : "whiteAlpha.900",
            _hover: {
              bg: colorMode === "light" ? "gray.200" : "whiteAlpha.300",
              _disabled: { bg },
            },
          };
        }
        const darkText = colorScheme === "yellow" || colorScheme === "cyan";
        const bg = `${colorScheme}.500`;
        return {
          bg,
          borderRadius: "lg",
          color: darkText ? "gray.900" : "white",
          shadow: "inset 0 1px 0 0 rgb(255 255 255/.2)",
          _hover: {
            bg: colorMode === "light" ? `${colorScheme}.600` : `${colorScheme}.400`,
            _disabled: { bg },
          },
        };
      },
    },
  },
  Modal: {
    baseStyle: ({ colorMode }: StyleFunctionProps) => ({
      overlay: {
        backdropFilter: "blur(12px)",
        bg:
          colorMode === "light"
            ? "rgba(247, 250, 252, 0.72)"
            : "rgba(23, 25, 35, 0.55)",
        transform: "translateZ(0px)",
      },
      dialog: {
        bg:
          colorMode === "light"
            ? "rgba(255, 255, 255, 0.88)"
            : "rgba(23, 25, 35, 0.86)",
        backdropFilter: "blur(16px)",
        borderWidth: "2px",
        borderColor: colorMode === "light" ? "gray.200" : "gray.750",
        borderRadius: "2xl",
        shadow: "2xl",
      },
    }),
  },
  Popover: {
    baseStyle: ({ colorMode }: StyleFunctionProps) => ({
      popper: {
        width: "fit-content",
        maxWidth: "fit-content",
      },
      content: {
        background:
          colorMode == "light"
            ? "rgba(255, 255, 255, 0.88)"
            : "rgba(23, 25, 35, 0.86)",
        backdropFilter: "blur(16px)",
        borderWidth: "2px",
        borderColor: colorMode == "light" ? "gray.200" : "gray.750",
        borderRadius: "xl",
        shadow: "xl",
      },
    }),
  },
  Input: {
    baseStyle: {
      field: {
        _placeholder: {
          color: "gray.500",
        },
        borderRadius: "lg",
      },
    },
    sizes: {
      md: {
        field: {
          px: "14px",
        },
      },
    },
  },
  FormLabel: {
    baseStyle: ({ colorMode }: StyleFunctionProps) => ({
      fontSize: "sm",
      color: colorMode == "light" ? "gray.600" : "gray.400",
    }),
  },
  Textarea: {
    baseStyle: {
      _placeholder: {
        color: "gray.500",
      },
    },
    sizes: {
      md: {
        px: "14px",
      },
    },
  },
  Menu: {
    baseStyle: ({ colorMode }: StyleFunctionProps) => ({
      list: {
        bg:
          colorMode === "light"
            ? "rgba(255, 255, 255, 0.88)"
            : "rgba(23, 25, 35, 0.86)",
        backdropFilter: "blur(16px)",
        borderWidth: "2px",
        borderColor: colorMode === "light" ? "gray.200" : "gray.750",
        shadow: "xl",
        borderRadius: "xl",
        p: "1.5",
      },
      divider: {
        borderColor: colorMode === "light" ? "gray.200" : "gray.750",
        my: "1.5",
      },
    }),
  },
  Tooltip: {
    baseStyle: ({ colorMode }: StyleFunctionProps) => ({
      borderRadius: "lg",
      bg:
        colorMode == "light"
          ? "rgba(255, 255, 255, 0.9)"
          : "rgba(23, 25, 35, 0.88)",
      backdropFilter: "blur(12px)",
      borderWidth: "1px",
      borderColor: colorMode == "light" ? "gray.200" : "gray.750",
      textColor: colorMode == "light" ? "black" : "white",
      shadow: "lg",
    }),
  },
  Container: {
    baseStyle: {
      px: { base: 4, sm: 8 },
    },
  },
  Link: {
    baseStyle: {
      _hover: { textDecoration: "none" },
    },
  },
  Switch: {
    baseStyle: ({ colorMode }: StyleFunctionProps) => ({
      track: {
        borderWidth: "2px",
        borderColor: colorMode == "light" ? "gray.100" : "gray.700",
        bg: colorMode == "light" ? "gray.200" : "gray.750",
        _checked: {
          bg: "blue.300",
        },
      },
    }),
  },
  Skeleton: skeletonTheme,
  Checkbox: {
    baseStyle: () => ({
      control: {
        rounded: "md",
        _checked: { background: "blue.400", borderColor: "blue.400" },
      },
      icon: { color: "white", padding: "2px" },
    }),
  },
  Avatar: {
    baseStyle: ({ colorMode }: StyleFunctionProps) => ({
      excessLabel: {
        bg: colorMode == "light" ? "gray.200" : "gray.700",
        fontWeight: 600,
      },
    }),
  },
};

export const styles = {
  global: (props: ChakraProps) => ({
    body: {
      bg: mode("gray.50", "gray.1000")(props),
    },
  }),
};

export const breakpoints = {
  base: "0em", // 0px
  sm: "30em", // ~480px. em is a relative unit and is dependant on the font-size.
  sd: "40em", // ~640px
  md: "48em", // ~768px
  lg: "62em", // ~992px
  xl: "80em", // ~1280px
  "2xl": "96em", // ~1536px
};

export const theme = extendTheme({
  fonts,
  components,
  colors,
  config,
  styles,
  breakpoints,
}) as ChakraTheme;
