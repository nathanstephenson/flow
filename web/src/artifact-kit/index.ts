import "@tailwindcss/browser";
import htm from "htm";
import * as React from "react";
import * as ReactDOM from "react-dom/client";
import animateCss from "tw-animate-css?raw";
import shadcnCss from "shadcn/tailwind.css?raw";
import interFont from "@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?inline";

import themeCss from "../theme.css?raw";
import { installSquircleFallback } from "../lib/squircle-fallback";
import * as accordion from "../components/ui/accordion";
import * as alertDialog from "../components/ui/alert-dialog";
import * as badge from "../components/ui/badge";
import * as button from "../components/ui/button";
import * as checkbox from "../components/ui/checkbox";
import * as combobox from "../components/ui/combobox";
import * as dialog from "../components/ui/dialog";
import * as dropdownMenu from "../components/ui/dropdown-menu";
import * as input from "../components/ui/input";
import * as inputGroup from "../components/ui/input-group";
import * as select from "../components/ui/select";
import * as separator from "../components/ui/separator";
import * as sheet from "../components/ui/sheet";
import * as skeleton from "../components/ui/skeleton";
import * as switchControl from "../components/ui/switch";
import * as tabs from "../components/ui/tabs";
import * as textarea from "../components/ui/textarea";
import * as tooltip from "../components/ui/tooltip";
import * as icons from "./icons";

const style = document.createElement("style");
style.type = "text/tailwindcss";
style.textContent = [
  `@font-face { font-family: 'Inter Variable'; font-style: normal; font-weight: 100 900; font-display: block; src: url(${interFont}) format('woff2'); }`,
  animateCss,
  shadcnCss,
  themeCss,
].join("\n");
document.head.append(style);
if (!CSS.supports("corner-shape", "squircle")) installSquircleFallback(document.documentElement);

const root = document.documentElement;
const light = matchMedia("(prefers-color-scheme: light)");
const applyScheme = (): void => {
  root.classList.toggle("dark", !light.matches);
};
applyScheme();
light.addEventListener("change", applyScheme);
addEventListener("beforeprint", () => root.classList.remove("dark"));
addEventListener("afterprint", applyScheme);

const Flow = {
  ...accordion,
  ...alertDialog,
  ...badge,
  ...button,
  ...checkbox,
  ...combobox,
  ...dialog,
  ...dropdownMenu,
  ...input,
  ...inputGroup,
  ...select,
  ...separator,
  ...sheet,
  ...skeleton,
  ...switchControl,
  ...tabs,
  ...textarea,
  ...tooltip,
  icons,
  render(node: React.ReactNode, element: Element): void {
    ReactDOM.createRoot(element).render(node);
  },
};

Object.assign(globalThis, { React, ReactDOM, html: htm.bind(React.createElement), Flow });
