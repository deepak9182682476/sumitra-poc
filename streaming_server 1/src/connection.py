import base64
import gc
import logging
import os
import re
import subprocess
import threading
import time
from queue import Empty, Full, Queue
import cv2
import numpy as np

# Configure logging
logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s [%(levelname)s] [Connection] %(message)s'
)
logger = logging.getLogger("Connection")

# Picture qualities a client can ask for (/stream?q=sd|hd). Default sd.
QUALITIES = ('sd', 'hd')

# V3: FFmpeg version, read once ("ffmpeg -version") and logged at start-up.
# The RTSP socket timeout option changed name: -stimeout on FFmpeg 4.x, -timeout on 5 and later
# (on 4.x, -timeout means "wait for an incoming connection", which is not what we want).
_FFMPEG_MAJOR = None


def ffmpeg_major_version():
    """Runs 'ffmpeg -version' once, logs the first line, returns the major version (0 = unknown)."""
    global _FFMPEG_MAJOR
    if _FFMPEG_MAJOR is None:
        try:
            out = subprocess.run(['ffmpeg', '-version'], capture_output=True, text=True, timeout=10).stdout
            first = out.splitlines()[0] if out else ''
            m = re.search(r'version\s+n?(\d+)\.', first)
            _FFMPEG_MAJOR = int(m.group(1)) if m else 0
            logger.info(f"FFmpeg: {first or 'no output'} -> RTSP socket timeout option: {rtsp_timeout_option()}")
        except Exception as e:
            _FFMPEG_MAJOR = 0
            logger.warning(f"Could not run 'ffmpeg -version': {e}")
    return _FFMPEG_MAJOR


def rtsp_timeout_option():
    major = _FFMPEG_MAJOR if _FFMPEG_MAJOR is not None else 0
    # 4.x and older: -stimeout. 5+ (and unknown / git builds, which are recent): -timeout
    return '-stimeout' if 0 < major <= 4 else '-timeout'


class Connection:
    def __init__(self, ip, rtsp_url, width=1280, height=720, fps=25, jpeg_quality=85,
                 sd_height=720, sd_jpeg_quality=80, hd_jpeg_quality=92):
        self.ip = str(ip)
        self.rtsp_url = str(rtsp_url)

        # Stream resolution and performance settings
        # V6/V9: width/height are no longer used to scale the picture (it keeps its own shape).
        # They stay as the expected size until the first frame tells the real one.
        self.w = int(width)
        self.h = int(height)
        self.fps = int(fps)
        self.jpeg_quality = int(jpeg_quality)   # (earlier: one quality for all clients) kept for the log line

        # V9: SD = at most sd_height lines (even width, same shape), HD = native size
        self.sd_height = int(sd_height)
        self.quality = {'sd': int(sd_jpeg_quality), 'hd': int(hd_jpeg_quality)}
        self.native_w = 0                # size FFmpeg / the file delivers (0 = not known yet)
        self.native_h = 0
        self.sd_w = 0
        self.sd_h = 0
        # Clients connected per picture quality (+ /b64stream). A quality is encoded only while > 0.
        self.clients = {'sd': 0, 'hd': 0, 'b64': 0}
        self.jpeg = {'sd': None, 'hd': None}      # latest JPEG per quality
        self.jpeg_id = {'sd': -1, 'hd': -1}       # frame_id each JPEG belongs to
        self.b64_id = -1

        # V4: RTSP transport. TCP first; after 3 failed connects try UDP once.
        self.transport = 'tcp'
        self.tcp_failures = 0
        self._session_frames = 0         # frames received in the current FFmpeg / file session
        self._size_event = threading.Event()

        # V2: FFmpeg warnings/errors are logged at WARNING, at most one line per 10 s per source
        self._err_interval = 10.0
        self._err_last = 0.0
        self._err_skipped = 0

        # State & lifecycle flags
        self.running = True              # Global lifecycle for this camera connection
        self._ingest_running = False     # Lifecycle of current ingestion session (FFmpeg / OpenCV)
        self.reconnect_event = threading.Event()
        
        # Frame storage & condition variable for zero-latency multi-client notification
        self.lock = threading.Lock()
        self.frame_condition = threading.Condition(self.lock)
        self.frame = None                # NumPy BGR array
        self.latest_jpeg = None          # Pre-encoded JPEG bytes (cached for all /stream clients)
        self.latest_b64 = None           # Pre-encoded Base64 string (cached for all /b64stream clients)
        self.frame_id = 0                # Monotonic frame counter

        # Watchdog & health tracking
        self.last_frame_time = 0.0
        self.watchdog_interval = 2.0     # Check every 2 seconds
        self.watchdog_timeout = 6.0      # Trigger reconnect if no frames for 6s
        
        # Queue & processes
        self.frame_queue = Queue(maxsize=3)  # Low buffer to enforce strict real-time streaming
        self.ffmpeg_process = None
        self.threads = []
        
        # Determine source type
        self.is_video_file = self.rtsp_url.lower().endswith(
            ('.mp4', '.mkv', '.avi', '.mov', '.wmv', '.flv', '.m4v')
        )

    # -------------------------------------------------------------------------
    # Helper: Exact Byte Reader for Pipes (Handles High Resolutions)
    # -------------------------------------------------------------------------
    @staticmethod
    def _read_exact(pipe, num_bytes):
        """
        Reads exactly num_bytes from a pipe stream.
        Accumulates partial reads from OS pipe buffers (crucial for 720p/1080p).
        Returns None on EOF or broken pipe.
        """
        chunks = []
        bytes_read = 0
        while bytes_read < num_bytes:
            chunk = pipe.read(min(num_bytes - bytes_read, 262144))  # 256KB read chunk
            if not chunk:
                return None  # Stream closed or EOF
            chunks.append(chunk)
            bytes_read += len(chunk)
        return b''.join(chunks) if len(chunks) > 1 else chunks[0]

    # -------------------------------------------------------------------------
    # Ingestion Supervisor & Auto-Reconnect
    # -------------------------------------------------------------------------
    def video_stream(self, sleep_interval=0.04, connection_retry=True):
        """
        Supervisor thread that manages video ingestion.
        Automatically reconnects if the camera stream drops or freezes.
        """
        logger.info(
            f"[{self.ip}] Starting video supervisor for {self.rtsp_url} "
            f"({self.w}x{self.h} @ {self.fps}fps, Q={self.jpeg_quality})"
        )
        retries = 0

        while self.running:
            self.reconnect_event.clear()
            self._ingest_running = True
            self._session_frames = 0

            try:
                if self.is_video_file:
                    self._play_recorded_video(sleep_interval)
                else:
                    self._run_ffmpeg_pipeline()
            except Exception as e:
                logger.error(f"[{self.ip}] Ingestion error: {e}", exc_info=True)
            finally:
                self._stop_ingest()

            if not self.running:
                break

            # V4: count failed connects (a session that never produced a frame)
            if not self.is_video_file and self._is_rtsp():
                self._update_transport(self._session_frames > 0)

            if not connection_retry:
                logger.info(f"[{self.ip}] connection_retry is False. Supervisor exiting.")
                break

            retries += 1
            # Exponential backoff capped at 5 seconds for rapid recovery
            backoff = min(2 ** min(retries, 4), 5)
            logger.warning(
                f"[{self.ip}] Stream disconnected or stalled. Reconnecting in {backoff}s (attempt {retries})..."
            )

            # Wait backoff time while listening for shutdown
            sleep_end = time.time() + backoff
            while self.running and time.time() < sleep_end:
                time.sleep(0.2)

            # Reset retry count if stream was healthy
            if self.last_frame_time > 0 and (time.time() - self.last_frame_time < 20):
                retries = 0

    # -------------------------------------------------------------------------
    # FFmpeg Ingestion Pipeline (RTSP / Network Streams)
    # -------------------------------------------------------------------------
    def _is_rtsp(self):
        return self.rtsp_url.lower().startswith(('rtsp://', 'rtsps://'))

    def _update_transport(self, got_frames):
        """V4: after 3 failed TCP connects try UDP once; keep the transport that works until it fails."""
        if got_frames:
            self.tcp_failures = 0
            return
        if self.transport == 'udp':
            logger.warning(f"[{self.ip}] UDP connect failed too. Back to TCP.")
            self.transport = 'tcp'
            self.tcp_failures = 0
            return
        self.tcp_failures += 1
        if self.tcp_failures >= 3:
            logger.warning(f"[{self.ip}] {self.tcp_failures} TCP connects failed. Trying UDP once.")
            self.transport = 'udp'
            self.tcp_failures = 0

    def _run_ffmpeg_pipeline(self):
        """
        Launches FFmpeg (TCP, or UDP after 3 failed TCP connects) and manages reader, decoder,
        watchdog, and error logger.
        """
        is_rtsp = self._is_rtsp()

        # command = [
        #     'ffmpeg',
        #     '-hide_banner',
        #     '-loglevel', 'error',
        # ]   (earlier: errors only, and they were logged at DEBUG, so they never showed - V2)
        # level+info: every line carries its level ([info] / [warning] / [error]); warnings and errors
        # go to the log at WARNING, info lines at DEBUG (one of them gives the picture size - V6/V9)
        command = [
            'ffmpeg',
            '-hide_banner',
            '-nostats',
            '-loglevel', 'level+info',
        ]

        if is_rtsp:
            command.extend([
                # '-rtsp_transport', 'tcp',    # TCP guarantees zero packet drops   (earlier: always TCP)
                '-rtsp_transport', self.transport,   # V4: tcp, or udp once after 3 failed TCP connects
                # '-timeout', '5000000',       # 5s RTSP timeout (in microseconds)   (earlier: on FFmpeg 4.x this means "listen")
                rtsp_timeout_option(), '5000000',    # V3: 5 s socket timeout, option name by FFmpeg version
                '-reorder_queue_size', '0',  # Zero delay packet reordering
                '-buffer_size', '2048000',   # 2MB buffer for high-res streams
            ])

        command.extend([
            '-fflags', 'nobuffer',
            '-flags', 'low_delay',
            '-i', self.rtsp_url,
            '-an',                         # No audio
            '-sn',                         # No subtitles
            '-dn',                         # No data
            # '-vf', f'scale={self.w}:{self.h}',   (earlier: stretched every picture to 1280x720 - V6)
            # V9: decode ONCE at the camera's own size; SD / HD pictures are made in Python
            '-r', str(self.fps),
            '-f', 'rawvideo',
            '-pix_fmt', 'bgr24',
            '-'
        ])

        self._size_event.clear()
        # logger.info(f"[{self.ip}] Spawning FFmpeg process (Target: {self.w}x{self.h} TCP)...")
        logger.info(f"[{self.ip}] Spawning FFmpeg process (native size, {self.transport.upper()})...")
        try:
            self.ffmpeg_process = subprocess.Popen(
                command,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                bufsize=10**7
            )
        except Exception as e:
            logger.error(f"[{self.ip}] Failed to spawn FFmpeg: {e}")
            return

        # Start ingestion helper threads
        t_read = threading.Thread(target=self._thread_read_frames, daemon=True, name=f"read-{self.ip}")
        t_decode = threading.Thread(target=self._thread_decode_frames, daemon=True, name=f"decode-{self.ip}")
        t_watchdog = threading.Thread(target=self._thread_watchdog, daemon=True, name=f"watchdog-{self.ip}")
        t_err = threading.Thread(target=self._thread_log_errors, daemon=True, name=f"err-{self.ip}")

        self.threads = [t_read, t_decode, t_watchdog, t_err]
        for t in self.threads:
            t.start()

        # Supervision loop: monitors FFmpeg process status and reconnect events
        while self.running and self._ingest_running and not self.reconnect_event.is_set():
            if self.ffmpeg_process and self.ffmpeg_process.poll() is not None:
                rc = self.ffmpeg_process.returncode
                logger.warning(f"[{self.ip}] FFmpeg process exited (code {rc}). Reconnecting...")
                self.reconnect_event.set()
                break
            self.reconnect_event.wait(timeout=0.5)

    def _thread_read_frames(self):
        """Reads raw BGR frames from FFmpeg stdout into frame queue using exact reader."""
        # frame_bytes = self.w * self.h * 3   (earlier: fixed 1280x720)
        # V6/V9: wait until FFmpeg reports the output size (stderr "Output #0 ... rawvideo ... WxH")
        while self.running and self._ingest_running and not self.reconnect_event.is_set():
            if self._size_event.wait(timeout=0.5):
                break
        if not self._size_event.is_set():
            return
        w, h = self.native_w, self.native_h
        frame_bytes = w * h * 3

        while self.running and self._ingest_running and not self.reconnect_event.is_set():
            try:
                if not self.ffmpeg_process or not self.ffmpeg_process.stdout:
                    break

                raw_frame = self._read_exact(self.ffmpeg_process.stdout, frame_bytes)
                if not raw_frame:
                    logger.warning(f"[{self.ip}] EOF or incomplete frame from FFmpeg. Reconnecting...")
                    self.reconnect_event.set()
                    break

                # Put into queue; discard oldest if full to maintain zero latency
                item = (w, h, raw_frame)   # (earlier: raw bytes only; the size was fixed)
                try:
                    self.frame_queue.put_nowait(item)
                except Full:
                    try:
                        self.frame_queue.get_nowait()
                    except Empty:
                        pass
                    try:
                        self.frame_queue.put_nowait(item)
                    except Full:
                        pass

            except Exception as e:
                logger.error(f"[{self.ip}] Exception reading FFmpeg stdout: {e}")
                self.reconnect_event.set()
                break

    def _thread_decode_frames(self):
        """
        Pulls raw bytes, decodes into NumPy array, pre-encodes JPEG/Base64 once,
        and broadcasts to all waiting HTTP clients using Condition variable.
        """
        while self.running and self._ingest_running and not self.reconnect_event.is_set():
            try:
                # raw_frame = self.frame_queue.get(timeout=0.5)
                w, h, raw_frame = self.frame_queue.get(timeout=0.5)
            except Empty:
                continue

            try:
                # arr = np.frombuffer(raw_frame, np.uint8).reshape((self.h, self.w, 3))
                arr = np.frombuffer(raw_frame, np.uint8).reshape((h, w, 3))
                # (earlier: one JPEG + one base64 for every frame, whoever was watching)
                # ret, buffer = cv2.imencode('.jpg', arr, [int(cv2.IMWRITE_JPEG_QUALITY), self.jpeg_quality])
                # if ret:
                #     jpeg_bytes = buffer.tobytes()
                #     b64_str = base64.b64encode(buffer).decode()
                #     with self.frame_condition:
                #         self.frame = arr; self.latest_jpeg = jpeg_bytes; self.latest_b64 = b64_str
                #         self.frame_id += 1; self.last_frame_time = time.time()
                #         self.frame_condition.notify_all()
                self._publish_frame(arr)
            except Exception as e:
                logger.error(f"[{self.ip}] Error decoding frame: {e}")

    # -------------------------------------------------------------------------
    # V9: SD / HD pictures from ONE decoded frame, encoded only while watched
    # -------------------------------------------------------------------------
    def _sd_frame(self, frame):
        """SD = at most sd_height lines high, even width, same shape (never enlarged)."""
        h, w = frame.shape[:2]
        if h <= self.sd_height:
            return frame
        new_w = max(2, int(round(w * self.sd_height / h / 2.0)) * 2)
        return cv2.resize(frame, (new_w, self.sd_height), interpolation=cv2.INTER_AREA)

    def _encode(self, frame, quality):
        ret, buffer = cv2.imencode('.jpg', frame, [int(cv2.IMWRITE_JPEG_QUALITY), quality])
        return buffer if ret else None

    def _publish_frame(self, frame):
        """Stores the new frame and encodes only the qualities someone is watching."""
        h, w = frame.shape[:2]
        want_hd = self.clients['hd'] > 0
        want_b64 = self.clients['b64'] > 0
        want_sd = self.clients['sd'] > 0 or want_b64
        hd_buf = self._encode(frame, self.quality['hd']) if want_hd else None
        sd_img = self._sd_frame(frame) if want_sd else None
        sd_buf = self._encode(sd_img, self.quality['sd']) if sd_img is not None else None
        # V8: base64 only while a /b64stream client is connected
        b64_str = base64.b64encode(sd_buf).decode() if (want_b64 and sd_buf is not None) else None

        with self.frame_condition:
            first = self._session_frames == 0
            self._session_frames += 1
            self.frame = frame
            self.native_w, self.native_h = w, h
            self.w, self.h = w, h
            self.frame_id += 1
            fid = self.frame_id
            if hd_buf is not None:
                self.jpeg['hd'] = hd_buf.tobytes()
                self.jpeg_id['hd'] = fid
            if sd_buf is not None:
                self.jpeg['sd'] = sd_buf.tobytes()
                self.jpeg_id['sd'] = fid
                self.latest_jpeg = self.jpeg['sd']       # kept for older callers
                self.sd_h, self.sd_w = sd_img.shape[:2]
            if b64_str is not None:
                self.latest_b64 = b64_str
                self.b64_id = fid
            self.last_frame_time = time.time()
            # Wake up all waiting client streaming threads instantly
            self.frame_condition.notify_all()
        if first:
            how = self.transport.upper() if (self._is_rtsp() and not self.is_video_file) else 'file'
            logger.info(f"[{self.ip}] First frame {w}x{h} ({how}).")

    def _thread_watchdog(self):
        """
        Monitors frame arrival timestamps.
        Triggers an immediate reconnect if frames stop arriving.
        """
        grace_period_end = time.time() + 10.0  # Initial 10s grace for connection handshake

        while self.running and self._ingest_running and not self.reconnect_event.is_set():
            time.sleep(self.watchdog_interval)
            now = time.time()

            # if now < grace_period_end and self.last_frame_time == 0:
            #     continue
            # (earlier: the grace applied only to the very first connect; after a drop the old
            #  last_frame_time made the watchdog cut every reconnect after 2 s, before RTSP had set up)
            if now < grace_period_end and self._session_frames == 0:
                continue

            if self._session_frames == 0 and now >= grace_period_end:
                logger.warning(f"[{self.ip}] Watchdog: No initial frames received within grace period. Reconnecting...")
                self.reconnect_event.set()
                break

            if self.last_frame_time > 0 and (now - self.last_frame_time > self.watchdog_timeout):
                logger.warning(
                    f"[{self.ip}] Watchdog detected stalled stream (no frames for "
                    f"{now - self.last_frame_time:.1f}s). Triggering auto-reconnect..."
                )
                self.reconnect_event.set()
                break
            elif self.last_frame_time == 0 and now >= grace_period_end:
                logger.warning(f"[{self.ip}] Watchdog: No initial frames received within grace period. Reconnecting...")
                self.reconnect_event.set()
                break

    def _thread_log_errors(self):
        """Logs stderr from FFmpeg without spinning CPU when pipe closes."""
        while self.running and self._ingest_running:
            try:
                if not self.ffmpeg_process or not self.ffmpeg_process.stderr:
                    break
                line = self.ffmpeg_process.stderr.readline()
                if not line:
                    break
                msg = line.decode('utf-8', errors='replace').strip()
                if msg:
                    # logger.debug(f"[{self.ip}] FFmpeg log: {msg}")   (earlier: never shown at INFO)
                    self._handle_ffmpeg_line(msg)
            except Exception:
                break

    _SIZE_RE = re.compile(r'Video: rawvideo.*?(\d{2,5})x(\d{2,5})')

    def _handle_ffmpeg_line(self, msg):
        """V2: warnings/errors at WARNING, max one per 10 s per source (the rest counted).
        Info lines at DEBUG; the output-stream line gives the native picture size."""
        if '[warning]' in msg or '[error]' in msg or '[fatal]' in msg or '[panic]' in msg:
            now = time.time()
            if now - self._err_last >= self._err_interval:
                extra = f" ({self._err_skipped} more FFmpeg lines skipped)" if self._err_skipped else ""
                logger.warning(f"[{self.ip}] FFmpeg: {msg}{extra}")
                self._err_last = now
                self._err_skipped = 0
            else:
                self._err_skipped += 1
            return
        logger.debug(f"[{self.ip}] FFmpeg log: {msg}")
        if not self._size_event.is_set():
            m = self._SIZE_RE.search(msg)
            if m:
                self.native_w, self.native_h = int(m.group(1)), int(m.group(2))
                self._size_event.set()

    def _stop_ingest(self):
        """Safely stops active FFmpeg process and its worker threads."""
        self._ingest_running = False
        self.reconnect_event.set()

        # Stop FFmpeg process
        if self.ffmpeg_process:
            try:
                if self.ffmpeg_process.poll() is None:
                    self.ffmpeg_process.terminate()
                    try:
                        self.ffmpeg_process.wait(timeout=1.5)
                    except subprocess.TimeoutExpired:
                        self.ffmpeg_process.kill()
                        self.ffmpeg_process.wait(timeout=1.0)
            except Exception as e:
                logger.debug(f"[{self.ip}] Error terminating FFmpeg: {e}")
            self.ffmpeg_process = None

        # Empty frame queue
        while not self.frame_queue.empty():
            try:
                self.frame_queue.get_nowait()
            except Empty:
                break

        # Join helper threads
        for t in self.threads:
            if t and t.is_alive() and t != threading.current_thread():
                t.join(timeout=1.0)
        self.threads = []

    # -------------------------------------------------------------------------
    # Recorded Video Playback (Mock Stream Loop)
    # -------------------------------------------------------------------------
    def _play_recorded_video(self, sleep_interval):
        """Plays recorded video file, continuously looping back to start on EOF."""
        logger.info(f"[{self.ip}] Playing recorded video mock: {self.rtsp_url}")
        vid = cv2.VideoCapture(self.rtsp_url)
        if not vid.isOpened():
            logger.error(f"[{self.ip}] Cannot open video file: {self.rtsp_url}")
            time.sleep(2.0)
            return

        # Use file dimensions or scale if specified
        source_w = int(vid.get(cv2.CAP_PROP_FRAME_WIDTH)) or self.w
        source_h = int(vid.get(cv2.CAP_PROP_FRAME_HEIGHT)) or self.h

        try:
            while self.running and self._ingest_running:
                success, frame = vid.read()
                if not success:
                    # Video finished! Loop seamlessly back to start
                    logger.info(f"[{self.ip}] Video EOF reached. Rewinding to start.")
                    vid.set(cv2.CAP_PROP_POS_FRAMES, 0)
                    success, frame = vid.read()
                    if not success:
                        time.sleep(1.0)
                        break

                # Resize if target resolution differs from source
                # if (source_w, source_h) != (self.w, self.h):
                #     frame = cv2.resize(frame, (self.w, self.h), interpolation=cv2.INTER_LINEAR)
                # (earlier: stretched to 1280x720 - V6; now the file keeps its own size, SD/HD made below)

                # Pre-encode JPEG once
                # ret, buffer = cv2.imencode('.jpg', frame, [int(cv2.IMWRITE_JPEG_QUALITY), self.jpeg_quality])
                # if ret: ... self.latest_jpeg / self.latest_b64 / frame_id / notify_all   (earlier)
                self._publish_frame(frame)

                time.sleep(sleep_interval)
        finally:
            vid.release()

    # -------------------------------------------------------------------------
    # Client Streaming Endpoints (High Concurrency, Zero Duplicate Encoding)
    # -------------------------------------------------------------------------
    def get_stream(self, quality='sd'):
        """
        Yields multipart MJPEG stream to HTTP clients.
        MULTIPLEXED & HIGH-CONCURRENCY:
        - Uses pre-encoded JPEG cached in memory; does NOT re-encode for each client.
        - 1 client or 50 clients consume identical CPU (per quality).
        - Condition variable wakes client threads instantaneously on new frames.
        - RESILIENT: Does not close when camera reconnects.
        V9: quality 'sd' (default) or 'hd'. The client is counted while connected, so a quality
        is encoded only while somebody watches it.
        """
        q = 'hd' if str(quality).lower() == 'hd' else 'sd'
        last_sent_frame_id = -1
        with self.frame_condition:
            self.clients[q] += 1
        logger.info(f"[{self.ip}] {q.upper()} client connected ({self.clients[q]} now).")

        try:
            while self.running:
                with self.frame_condition:
                    # Wait until a fresh frame arrives or timeout for heartbeat
                    # if self.frame_id == last_sent_frame_id or self.latest_jpeg is None:
                    if self.jpeg_id[q] == last_sent_frame_id or self.jpeg[q] is None:
                        self.frame_condition.wait(timeout=0.1)

                    # jpeg_data = self.latest_jpeg
                    # current_id = self.frame_id
                    jpeg_data = self.jpeg[q]
                    current_id = self.jpeg_id[q]

                if jpeg_data is not None:
                    if current_id != last_sent_frame_id:
                        last_sent_frame_id = current_id
                        try:
                            yield (
                                b'--frame\r\n'
                                b'Content-Type: image/jpeg\r\n\r\n' + jpeg_data + b'\r\n'
                            )
                        except (GeneratorExit, BrokenPipeError, ConnectionResetError):
                            # Client disconnected or closed tab
                            break
                else:
                    # Waiting for first frame
                    time.sleep(0.05)
        finally:
            with self.frame_condition:
                self.clients[q] = max(0, self.clients[q] - 1)
            logger.info(f"[{self.ip}] {q.upper()} client left ({self.clients[q]} now).")

    def get_b64stream(self):
        """
        Yields Server-Sent Events (SSE) Base64 stream.
        MULTIPLEXED: Uses pre-encoded base64 string from cache.
        RESILIENT: Does not close when camera reconnects.
        V8: base64 is made only while at least one of these clients is connected.
        """
        last_sent_frame_id = -1
        with self.frame_condition:
            self.clients['b64'] += 1

        try:
            while self.running:
                with self.frame_condition:
                    # if self.frame_id == last_sent_frame_id or self.latest_b64 is None:
                    if self.b64_id == last_sent_frame_id or self.latest_b64 is None:
                        self.frame_condition.wait(timeout=0.1)

                    b64_data = self.latest_b64
                    # current_id = self.frame_id
                    current_id = self.b64_id

                if b64_data is not None:
                    if current_id != last_sent_frame_id:
                        last_sent_frame_id = current_id
                        try:
                            yield f"data:image/jpeg;base64,{b64_data}\n\n"
                        except (GeneratorExit, BrokenPipeError, ConnectionResetError):
                            break
                else:
                    time.sleep(0.05)
        finally:
            with self.frame_condition:
                self.clients['b64'] = max(0, self.clients['b64'] - 1)

    def get_image(self):
        """Returns single snapshot in base64 instantly from cache: (height, width, base64_str)."""
        # with self.lock:
        #     if self.frame is not None and self.latest_b64 is not None:
        #         return self.h, self.w, self.latest_b64
        # (earlier: base64 was always made for every frame; now it is made here, once, from the SD picture)
        with self.lock:
            frame = self.frame
            fid = self.frame_id
            sd = self.jpeg['sd'] if self.jpeg_id['sd'] == fid else None
            sd_w, sd_h = self.sd_w, self.sd_h
        if frame is None:
            return 0, 0, ""
        if sd is None:
            img = self._sd_frame(frame)
            buf = self._encode(img, self.quality['sd'])
            if buf is None:
                return 0, 0, ""
            sd = buf.tobytes()
            sd_h, sd_w = img.shape[:2]
        return sd_h, sd_w, base64.b64encode(sd).decode()

    def info(self):
        """Extra details for /status (V9)."""
        return {
            "native_size": f"{self.native_w}x{self.native_h}" if self.native_w else None,
            "sd_size": f"{self.sd_w}x{self.sd_h}" if self.sd_w else None,
            "clients": dict(self.clients),
            "transport": self.transport if (self._is_rtsp() and not self.is_video_file) else "file",
        }

    def stop(self):
        """Stops this camera stream permanently and cleans up all resources."""
        logger.info(f"[{self.ip}] Stopping camera connection...")
        self.running = False
        self._stop_ingest()
        with self.frame_condition:
            self.frame = None
            self.latest_jpeg = None
            self.latest_b64 = None
            self.jpeg = {'sd': None, 'hd': None}
            self.frame_condition.notify_all()
        gc.collect()
