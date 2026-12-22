/** Entry for the clipper vendor IIFE — Defuddle extraction + Readability fallback + HTML→Markdown. */
import DefuddleRaw from "defuddle/full";
import { Readability, isProbablyReaderable } from "@mozilla/readability";
import TurndownService from "turndown";
import { gfm } from "turndown-plugin-gfm";

const Defuddle = (DefuddleRaw && DefuddleRaw.default) || DefuddleRaw;
const createMarkdownContent =
  (Defuddle && Defuddle.createMarkdownContent) ||
  (DefuddleRaw && DefuddleRaw.createMarkdownContent) ||
  null;

export { Defuddle, createMarkdownContent, Readability, isProbablyReaderable, TurndownService, gfm };
