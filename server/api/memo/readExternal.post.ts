import { load } from "cheerio";
import { isFetchableUrl } from "~/lib/security";

type Request = {
  url: string;
};

export default defineEventHandler(async (event) => {
  const { url } = ((await readBody(event)) ?? {}) as Request;
  // Signed-in members only (middleware), ordinary public web pages only.
  if (!event.context.userId || !isFetchableUrl(url)) {
    return { success: false, title: "", favicon: "", message: "无法打开网页.手动填写标题吧!" };
  }
  let res: any;
  try {
    res = await $fetch(url, {
      timeout: 3000,
      responseType: "text",
    });
  } catch (e) {
    return {
      success: false,
      title: "",
      favicon: "",
      message: "无法打开网页.手动填写标题吧!",
    };
  }

  const $ = load(res as string);

  let icons = $("link[rel='icon']");
  if (icons.length === 0) {
    icons = $("link[rel='shortcut icon']");
  }
  if (icons.length === 0) {
    icons = $("link[rel='apple-touch-icon']");
  }
  let href = "";
  const urlObject =  new URL(url)
  if (icons.length > 0) {
    href = icons.attr("href") || '';
  }else{
    href = urlObject.origin+'/favicon.ico';
  }
  if (href.startsWith("//")) {
    href = urlObject.protocol + href;
  } else if (!href.startsWith("http")) {
    href = urlObject.origin + (href.startsWith('/') ? href : '/'+href);
  }

  return {
    title: $("title").text(),
    favicon: href,
    message: "",
    success: true,
  };
});
