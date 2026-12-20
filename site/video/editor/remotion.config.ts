/**
 * Studio and CLI settings. The public folder is the build output, where the recorder writes each clip's
 * timeline and footage and `render.mjs` stages the narration and music.
 */
import { Config } from "@remotion/cli/config";

Config.setRspack(true);
Config.setVideoImageFormat("jpeg");
Config.setJpegQuality(95);
Config.setOverwriteOutput(true);
Config.setDefaultPremountInSeconds(2);
Config.setPublicDir("../build/public");
