import { createContext, useContext, useEffect, useState } from "react";

import { type Key, type Lang, translate } from "./labels";

export { diagnostic } from "./diagnostics";
export { type Key, type Lang, translate } from "./labels";

type LangCtx = {
	lang: Lang;
	setLang: (l: Lang) => void;
	t: (key: Key) => string;
};

const Ctx = createContext<LangCtx>({
	lang: "zh",
	setLang: () => {},
	t: (key) => translate("zh", key),
});

function initialLang(): Lang {
	try {
		const saved = localStorage.getItem("motion-viewer-lang");
		if (saved === "en" || saved === "zh") return saved;
	} catch {
		// ignore storage errors
	}
	return "zh";
}

export function LangProvider({ children }: { children: React.ReactNode }) {
	const [lang, setLangState] = useState<Lang>(initialLang);
	const setLang = (next: Lang) => {
		setLangState(next);
		try {
			localStorage.setItem("motion-viewer-lang", next);
		} catch {
			// ignore storage errors
		}
	};
	useEffect(() => {
		document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
		document.title = "Motion Viewer";
	}, [lang]);
	const t = (key: Key) => translate(lang, key);
	return <Ctx.Provider value={{ lang, setLang, t }}>{children}</Ctx.Provider>;
}

export function useLang() {
	return useContext(Ctx);
}
