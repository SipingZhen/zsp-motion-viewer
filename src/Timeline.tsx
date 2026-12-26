import { useEffect, useState, useRef } from "react";
import {
	ChevronFirst,
	ChevronLast,
	Play,
	Pause,
	StepBack,
	StepForward,
	Square,
	Repeat2,
	ArrowLeftRight,
} from "lucide-react";
import type { Clip } from "./motion";
import { locate, playbackWindow } from "./motion/editor";
import { useLang } from "./i18n";
export function usePlayer(c: Clip) {
	const [requestedFrame, setFrame] = useState(0),
		[playing, play] = useState(false),
		[speed, speedTo] = useState(1),
		[loop, repeat] = useState(true);
	const [requestedStart, from] = useState(0),
		[stop, to] = useState<number>();
	const last = c.rows.length - 1,
		frame = Math.min(last, requestedFrame),
		start = Math.min(last, requestedStart),
		end = Math.min(last, stop ?? last);
	const current = useRef(0);
	current.current = frame;
	function seek(i: number) {
		play(false);
		setFrame(Math.max(0, Math.min(last, Math.round(i))));
	}
	function reset(nextFrame = 0) {
		play(false);
		setFrame(nextFrame);
		from(0);
		to(undefined);
	}
	function toggle() {
		if (
			!playing &&
			last &&
			(frame < start || frame > end || frame === (speed > 0 ? end : start))
		)
			setFrame(speed > 0 ? start : end);
		play(!playing && last > 0);
	}
	const { times, fps } = c;
	useEffect(() => {
		if (!playing) return;
		let id = 0;
		const begin = performance.now();
		const { low, high, initial } = playbackWindow(
			{ times, fps },
			start,
			end,
			current.current,
			speed,
		);
		function tick(t: number) {
			let x = initial + (Math.max(0, t - begin) / 1000) * speed;
			if (x >= high || x < low) {
				if (!loop) {
					setFrame(speed > 0 ? end : start);
					play(false);
					return;
				}
				x = low + ((((x - low) % (high - low)) + (high - low)) % (high - low));
			}
			setFrame(Math.min(end, locate(times, x)));
			id = requestAnimationFrame(tick);
		}
		id = requestAnimationFrame(tick);
		return () => cancelAnimationFrame(id);
	}, [playing, start, end, times, fps, speed, loop]);
	return {
		frame,
		seek,
		reset,
		toggle,
		playing,
		play,
		speed,
		speedTo,
		loop,
		repeat,
		start,
		from,
		end,
		to,
		last,
		c,
	};
}
export function Timeline({ p }: { p: ReturnType<typeof usePlayer> }) {
	const { t } = useLang();
	const {
		frame,
		seek,
		speed,
		speedTo,
		last,
		c,
		playing,
		loop,
		repeat,
		start,
		from,
		end,
		to,
	} = p;
	return (
		<footer>
			<div className="between">
				<div className="row name">
					<span className="dot" />
					<strong>{c.name}</strong>
					<small>{+c.fps.toFixed(2)} FPS</small>
				</div>
				<div className="row transport">
					<button title={t("First frame")} onClick={() => seek(0)}>
						<ChevronFirst />
					</button>
					<button title={t("Previous frame")} onClick={() => seek(frame - 1)}>
						<StepBack />
					</button>
					<button
						title={playing ? t("Pause") : t("Play")}
						className="primary round"
						onClick={p.toggle}
					>
						{playing ? <Pause /> : <Play />}
					</button>
					<button title={t("Next frame")} onClick={() => seek(frame + 1)}>
						<StepForward />
					</button>
					<button title={t("Last frame")} onClick={() => seek(last)}>
						<ChevronLast />
					</button>
					<button title={t("Stop")} onClick={() => seek(0)}>
						<Square />
					</button>
					<button
						title={t("Reverse")}
						aria-pressed={speed < 0}
						onClick={() => speedTo(-speed)}
					>
						<ArrowLeftRight />
					</button>
					<select
						aria-label={t("Speed")}
						value={Math.abs(speed)}
						onChange={(e) => speedTo(+e.target.value * Math.sign(speed))}
					>
						{[0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 4].map((v) => (
							<option key={v} value={v}>
								{speed < 0 ? "−" : ""}
								{v}×
							</option>
						))}
					</select>
				</div>
				<div className="row loop">
					<button
						title={t("Loop")}
						aria-pressed={loop}
						onClick={() => repeat(!loop)}
					>
						<Repeat2 />
					</button>
					<input
						aria-label={t("Loop start")}
						type="number"
						min={0}
						max={end}
						value={start}
						onChange={(e) => {
							p.play(false);
							from(Math.max(0, Math.min(end, Math.floor(+e.target.value))));
						}}
					/>
					–
					<input
						aria-label={t("Loop end")}
						type="number"
						value={end}
						min={start}
						max={last}
						onChange={(e) => {
							p.play(false);
							to(Math.min(last, Math.max(start, Math.floor(+e.target.value))));
						}}
					/>
				</div>
			</div>
			<div className="row scrub">
				<span>{t("Frame")}</span>
				<input
					data-testid="frame-index"
					aria-label={t("Frame index")}
					type="number"
					min={0}
					max={last}
					value={frame}
					onChange={(e) => seek(+e.target.value)}
				/>
				<small>/ {last}</small>
				<input
					className="bar"
					type="range"
					aria-label={t("Timeline")}
					min={0}
					max={last}
					value={frame}
					onChange={(e) => seek(+e.target.value)}
					style={{
						background:
							"linear-gradient(90deg,var(--a) " +
							(frame / (last || 1)) * 100 +
							"%,var(--track) 0)",
					}}
				/>
				<code>
					{c.times[frame].toFixed(3)}{" "}
					<small>/ {(c.times[last] + 1 / c.fps).toFixed(3)} s</small>
				</code>
			</div>
		</footer>
	);
}
