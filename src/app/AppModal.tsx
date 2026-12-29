import { LoaderCircle, Trash2, X } from "lucide-react";
import { useLang } from "../i18n";
import { diagnostic } from "../i18n/diagnostics";
import { Mapping, type Request } from "../Mapping";

const repository = "https://github.com/SipingZhen/zsp-motion-viewer";

export function AppModal({
	pending,
	busy,
	dialog,
	warnings,
	hasTracks,
	onCancel,
	onClose,
	onReset,
	onExport,
}: {
	pending?: Request;
	busy: string;
	dialog: string;
	warnings: string[];
	hasTracks: boolean;
	onCancel: () => void;
	onClose: () => void;
	onReset: () => void;
	onExport: (ext: string) => void;
}) {
	const { lang, t } = useLang();
	return (
		<div className="shade">
			<div className="modal">
				{pending ? (
					<Mapping request={pending} key={pending.name} />
				) : busy ? (
					<>
						<h3>
							<LoaderCircle className="spin" />
							{diagnostic(busy, lang)}
						</h3>
						<button onClick={onCancel}>{t("Cancel")}</button>
					</>
				) : (
					<>
						<button className="close" title={t("Close")} onClick={onClose}>
							<X />
						</button>
						<h2>
							{dialog === "Help" ||
							dialog === "Import report" ||
							dialog === "New session" ||
							dialog === "Export copy"
								? t(dialog)
								: diagnostic(dialog, lang)}
						</h2>
						{dialog === "Help" && (
							<>
								<p>
									<a
										href={repository}
										target="_blank"
										rel="noopener noreferrer"
									>
										GitHub · zsp-motion-viewer
									</a>
									<br />
									{t("Found a problem? ")}
									<a
										href={`${repository}/issues/new`}
										target="_blank"
										rel="noopener noreferrer"
									>
										{t("Open an issue")}
									</a>
									{t(
										". If you find this tool useful, please give it a star on GitHub!",
									)}
								</p>
								<p>
									{t(
										"For personal use only. Commercial use and direct or indirect financial gain are prohibited.",
									)}
									<br />
									{[
										["LICENSE.txt", "中文许可协议"],
										["LICENSE.en.txt", "English license"],
										["THIRD_PARTY_NOTICES.txt", t("Third-party notices")],
									].map(([path, label], index) => (
										<span key={path}>
											{index > 0 && " · "}
											<a
												href={`${import.meta.env.BASE_URL}${path}`}
												target="_blank"
												rel="noopener noreferrer"
											>
												{label}
											</a>
										</span>
									))}
								</p>
								<p>{t("help:1")}</p>
								<p>{t("help:2")}</p>
								<p>{t("help:3")}</p>
								<p>{t("help:4")}</p>
								<p>{t("help:5")}</p>
								<small>
									{t(
										"Files are processed locally. Refreshing clears unsaved edits. Imported SMPL models may remain in browser storage until you clear site data.",
									)}
								</small>
							</>
						)}
						{dialog === "Import report" &&
							[...new Set(warnings)].map((w) => (
								<p key={w}>{diagnostic(w, lang)}</p>
							))}
						{dialog === "New session" && (
							<>
								<p>
									{t("Remove all assets and unsaved edits from this tab?")}
								</p>
								<button className="primary" onClick={onReset}>
									<Trash2 />
									{t("Clear session")}
								</button>
							</>
						)}
						{dialog === "Export copy" && (
							<>
								<p>
									{t(
										"Export the displayed pose sequence in metres, radians and XYZW, Z up. JSON and NPZ include joint names, times and object tracks. CSV loses object names. NPY stores only root + joints, without timing.",
									)}
								</p>
								<p>
									{t(
										"Extra source fields, meshes, efforts and velocities are omitted.",
									)}
								</p>
								<div className="row">
									{["json", "npz", "csv", "npy"].map((x) => (
										<button
											className="secondary"
											disabled={x === "npy" && hasTracks}
											key={x}
											onClick={() => onExport(x)}
										>
											{x.toUpperCase()}
										</button>
									))}
								</div>
							</>
						)}
					</>
				)}
			</div>
		</div>
	);
}
