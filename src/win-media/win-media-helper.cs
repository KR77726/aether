// Native Windows Media & Occlusion Helper for Antigravity Wallpaper Engine.
// Compiles directly with stock .NET Framework 4.x csc.exe (C# 5 syntax) + Windows WinMetadata.
// Subsystems:
//   1. WASAPI Loopback audio capture + Radix-2 FFT (64 bands 0..255 at ~20Hz when enabled)
//   2. Windows GSMTC Now Playing + Album Artwork + Media Transport Controls (optional HAS_WINRT_SMTC)
//   3. Win32 + DWM Window Occlusion Probe (minimized / cloaked / fullscreen / Z-order coverage)
// Communication: stdio NDJSON (UTF-8 without BOM), clean exit on stdin EOF.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

#if HAS_WINRT_SMTC
using Windows.Foundation;
using Windows.Media;
using Windows.Media.Control;
using Windows.Storage.Streams;
#endif

namespace AgWeWinMedia
{
    // =========================================================================
    // Program Entry & Stdio NDJSON Protocol
    // =========================================================================
    internal static class Program
    {
        private static readonly object StdoutLock = new object();
        private static volatile bool _stopping = false;
        private static string _cacheDir = "";
        private static string _defaultProcessName = "Antigravity";

        private static WasapiLoopbackEngine _audioEngine;
        private static SmtcNowPlayingEngine _smtcEngine;

        internal static void EmitJson(string jsonLine)
        {
            if (_stopping && jsonLine.IndexOf("\"event\":", StringComparison.Ordinal) >= 0) return;
            lock (StdoutLock)
            {
                try
                {
                    Console.Out.WriteLine(jsonLine);
                    Console.Out.Flush();
                }
                catch
                {
                    _stopping = true;
                }
            }
        }

        internal static void EmitEvent(string jsonLine)
        {
            if (_stopping) return;
            EmitJson(jsonLine);
        }

        private static void EnableDpiAwareness()
        {
            try
            {
                // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = (IntPtr)(-4)
                Win32Occlusion.SetProcessDpiAwarenessContext(new IntPtr(-4));
                return;
            }
            catch { }
            try
            {
                Win32Occlusion.SetProcessDPIAware();
            }
            catch { }
        }

        public static int Main(string[] args)
        {
            Console.InputEncoding = new UTF8Encoding(false);
            Console.OutputEncoding = new UTF8Encoding(false);
            EnableDpiAwareness();

            bool initialAudio = false;
            for (int i = 0; i < args.Length; i++)
            {
                string a = args[i];
                if (a == "--cache-dir" && i + 1 < args.Length)
                {
                    _cacheDir = args[++i] ?? "";
                }
                else if (a == "--process" && i + 1 < args.Length)
                {
                    _defaultProcessName = args[++i] ?? "Antigravity";
                }
                else if (a == "--audio")
                {
                    initialAudio = true;
                }
                else if (a == "--no-audio")
                {
                    initialAudio = false;
                }
            }

            _audioEngine = new WasapiLoopbackEngine();
            _smtcEngine = new SmtcNowPlayingEngine(_cacheDir);

            if (initialAudio)
            {
                _audioEngine.SetEnabled(true);
            }
            _smtcEngine.StartBackgroundPolling();

            var serializer = new JavaScriptSerializer();
            serializer.MaxJsonLength = 32 * 1024 * 1024;

            try
            {
                string line;
                while (!_stopping && (line = Console.In.ReadLine()) != null)
                {
                    line = line.Trim();
                    if (line.Length == 0) continue;
                    HandleLine(line, serializer);
                }
            }
            catch
            {
                // stdin broken or closed
            }
            finally
            {
                ShutdownAll();
            }

            return 0;
        }

        private static void ShutdownAll()
        {
            _stopping = true;
            try { if (_audioEngine != null) _audioEngine.Dispose(); } catch { }
            try { if (_smtcEngine != null) _smtcEngine.Dispose(); } catch { }
        }

        private static void HandleLine(string line, JavaScriptSerializer serializer)
        {
            Dictionary<string, object> req = null;
            try
            {
                req = serializer.Deserialize<Dictionary<string, object>>(line);
            }
            catch
            {
                EmitJson("{\"ok\":false,\"error\":\"invalid-json\"}");
                return;
            }
            if (req == null) return;

            object idObj = null;
            req.TryGetValue("id", out idObj);
            string idPart = FormatIdField(idObj);

            string cmd = GetString(req, "cmd");
            if (string.IsNullOrEmpty(cmd))
            {
                cmd = GetString(req, "method");
            }
            cmd = (cmd ?? "").Trim().ToLowerInvariant();

            try
            {
                if (cmd == "hello")
                {
                    string features = _smtcEngine.IsCompiledSupported
                        ? "[\"wasapi\",\"smtc\",\"occlusion\"]"
                        : "[\"wasapi\",\"occlusion\"]";
                    string arch = Environment.Is64BitProcess ? "x64" : "x86";
                    EmitJson("{" + idPart + "\"ok\":true,\"protocol\":1,\"version\":\"1.0.0\",\"platform\":\"win32\",\"arch\":\""
                        + arch + "\",\"pid\":" + Process.GetCurrentProcess().Id + ",\"features\":" + features + "}");
                    return;
                }

                if (cmd == "ping")
                {
                    EmitJson("{" + idPart + "\"ok\":true,\"pong\":true}");
                    return;
                }

                if (cmd == "set_audio")
                {
                    bool enabled = GetBool(req, "enabled", false);
                    _audioEngine.SetEnabled(enabled);
                    string st;
                    string hint;
                    _audioEngine.GetStatus(out st, out hint);
                    EmitJson("{" + idPart + "\"ok\":true,\"enabled\":" + (enabled ? "true" : "false")
                        + ",\"status\":" + JsonUtil.Quote(st) + ",\"hint\":" + JsonUtil.Quote(hint) + "}");
                    return;
                }

                if (cmd == "now_playing")
                {
                    string status;
                    string hint;
                    string mediaJson = _smtcEngine.QueryNowJson(out status, out hint, true);
                    EmitJson("{" + idPart + "\"ok\":true,\"status\":" + JsonUtil.Quote(status)
                        + ",\"hint\":" + JsonUtil.Quote(hint) + ",\"media\":" + mediaJson + "}");
                    return;
                }

                if (cmd == "control")
                {
                    string action = GetString(req, "action");
                    string err;
                    bool accepted;
                    string mediaJson;
                    bool ok = _smtcEngine.Control(action, out accepted, out err, out mediaJson);
                    if (ok)
                    {
                        EmitJson("{" + idPart + "\"ok\":true,\"action\":" + JsonUtil.Quote(action)
                            + ",\"accepted\":" + (accepted ? "true" : "false")
                            + ",\"media\":" + mediaJson + "}");
                    }
                    else
                    {
                        EmitJson("{" + idPart + "\"ok\":false,\"action\":" + JsonUtil.Quote(action)
                            + ",\"error\":" + JsonUtil.Quote(err ?? "control-failed") + "}");
                    }
                    return;
                }

                if (cmd == "occlusion")
                {
                    string procName = GetString(req, "processName");
                    if (string.IsNullOrEmpty(procName)) procName = _defaultProcessName;
                    OcclusionResult occ = Win32Occlusion.Probe(procName);
                    EmitJson("{" + idPart + "\"ok\":true,\"occluded\":" + (occ.Occluded ? "true" : "false")
                        + ",\"reason\":" + JsonUtil.Quote(occ.Reason)
                        + ",\"processName\":" + JsonUtil.Quote(procName)
                        + ",\"windowCount\":" + occ.WindowCount
                        + ",\"coverage\":" + occ.Coverage.ToString("0.###", CultureInfo.InvariantCulture)
                        + ",\"occluder\":" + JsonUtil.Quote(occ.Occluder ?? "") + "}");
                    return;
                }

                if (cmd == "status")
                {
                    string aSt, aHint, mSt, mHint;
                    _audioEngine.GetStatus(out aSt, out aHint);
                    _smtcEngine.GetStatus(out mSt, out mHint);
                    EmitJson("{" + idPart + "\"ok\":true"
                        + ",\"audio\":{\"status\":" + JsonUtil.Quote(aSt) + ",\"hint\":" + JsonUtil.Quote(aHint) + "}"
                        + ",\"nowPlaying\":{\"status\":" + JsonUtil.Quote(mSt) + ",\"hint\":" + JsonUtil.Quote(mHint) + "}"
                        + ",\"occlusion\":{\"supported\":true,\"status\":\"ready\"}}");
                    return;
                }

                if (cmd == "shutdown")
                {
                    EmitJson("{" + idPart + "\"ok\":true}");
                    _stopping = true;
                    return;
                }

                EmitJson("{" + idPart + "\"ok\":false,\"error\":\"unknown-command\"}");
            }
            catch (Exception ex)
            {
                EmitJson("{" + idPart + "\"ok\":false,\"error\":" + JsonUtil.Quote(ex.Message) + "}");
            }
        }

        private static string FormatIdField(object idObj)
        {
            if (idObj == null) return "";
            if (idObj is int || idObj is long || idObj is double || idObj is decimal)
            {
                return "\"id\":" + Convert.ToString(idObj, CultureInfo.InvariantCulture) + ",";
            }
            return "\"id\":" + JsonUtil.Quote(Convert.ToString(idObj, CultureInfo.InvariantCulture)) + ",";
        }

        private static string GetString(Dictionary<string, object> map, string key)
        {
            object val;
            if (map != null && map.TryGetValue(key, out val) && val != null)
            {
                return Convert.ToString(val, CultureInfo.InvariantCulture);
            }
            return "";
        }

        private static bool GetBool(Dictionary<string, object> map, string key, bool fallback)
        {
            object val;
            if (map != null && map.TryGetValue(key, out val) && val != null)
            {
                if (val is bool) return (bool)val;
                bool parsed;
                if (bool.TryParse(Convert.ToString(val, CultureInfo.InvariantCulture), out parsed)) return parsed;
            }
            return fallback;
        }
    }

    // =========================================================================
    // Fast JSON Escaping Utility
    // =========================================================================
    internal static class JsonUtil
    {
        public static string Quote(string s)
        {
            if (s == null) return "null";
            var sb = new StringBuilder(s.Length + 8);
            sb.Append('"');
            for (int i = 0; i < s.Length; i++)
            {
                char c = s[i];
                switch (c)
                {
                    case '"': sb.Append("\\\""); break;
                    case '\\': sb.Append("\\\\"); break;
                    case '\b': sb.Append("\\b"); break;
                    case '\f': sb.Append("\\f"); break;
                    case '\n': sb.Append("\\n"); break;
                    case '\r': sb.Append("\\r"); break;
                    case '\t': sb.Append("\\t"); break;
                    default:
                        if (c < 0x20)
                        {
                            sb.Append("\\u");
                            sb.Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));
                        }
                        else
                        {
                            sb.Append(c);
                        }
                        break;
                }
            }
            sb.Append('"');
            return sb.ToString();
        }
    }

    // =========================================================================
    // Subsystem 1: Native Windows WASAPI Loopback Audio Spectrum (64 Bands)
    // =========================================================================
    internal sealed class WasapiLoopbackEngine : IDisposable
    {
        private const int BANDS = 64;
        private const int EDataFlowRender = 0;
        private const int ERoleConsole = 0;
        private const int ERoleMultimedia = 1;
        private const int CLSCTX_ALL = 23;
        private const int AUDCLNT_SHAREMODE_SHARED = 0;
        private const uint AUDCLNT_STREAMFLAGS_LOOPBACK = 0x00020000;
        private const uint AUDCLNT_BUFFERFLAGS_SILENT = 0x00000002;
        private const int AUDCLNT_E_DEVICE_INVALIDATED = unchecked((int)0x88890004);
        private const int AUDCLNT_E_SERVICE_NOT_RUNNING = unchecked((int)0x88890010);
        private const int STGM_READ = 0;

        private static readonly Guid CLSID_MMDeviceEnumerator = new Guid("BCDE0395-E52F-467C-8E3D-C4579291692E");
        private static readonly Guid IID_IAudioClient = new Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2");
        private static readonly Guid IID_IAudioCaptureClient = new Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317");
        private static readonly Guid KSDATAFORMAT_SUBTYPE_IEEE_FLOAT = new Guid("00000003-0000-0010-8000-00aa00389b71");
        private static readonly Guid KSDATAFORMAT_SUBTYPE_PCM = new Guid("00000001-0000-0010-8000-00aa00389b71");
        private static readonly Guid PKEY_Device_FriendlyName_FmtId = new Guid("A45C254E-DF1C-4EFD-8020-67D146A850E0");

        private readonly object _stateLock = new object();
        private volatile bool _enabled = false;
        private volatile bool _disposed = false;
        private int _generation = 0;
        private Thread _worker = null;
        private ManualResetEventSlim _settledEvent = null;
        private string _status = "off";
        private string _hint = "已在设置中关闭「系统音频反应」";

        public void GetStatus(out string status, out string hint)
        {
            lock (_stateLock)
            {
                status = _status;
                hint = _hint;
            }
        }

        private void SetStatus(string status, string hint, bool emit)
        {
            bool changed;
            lock (_stateLock)
            {
                changed = (_status != status || _hint != hint);
                _status = status;
                _hint = hint ?? "";
                if (_settledEvent != null && (status == "running" || status == "unavailable" || status == "off"))
                {
                    try { _settledEvent.Set(); } catch { }
                }
            }
            if (emit && changed)
            {
                Program.EmitEvent("{\"event\":\"audio_status\",\"status\":" + JsonUtil.Quote(status)
                    + ",\"hint\":" + JsonUtil.Quote(hint ?? "") + "}");
            }
        }

        public void SetEnabled(bool enabled)
        {
            Thread toJoin = null;
            ManualResetEventSlim waitEv = null;
            lock (_stateLock)
            {
                if (_disposed) return;
                if (_enabled == enabled && (enabled ? (_worker != null && _worker.IsAlive) : _worker == null))
                {
                    return;
                }
                _enabled = enabled;
                _generation++;
                int gen = _generation;

                if (!enabled)
                {
                    toJoin = _worker;
                    _worker = null;
                    _settledEvent = null;
                    _status = "off";
                    _hint = "已在设置中关闭「系统音频反应」";
                }
                else
                {
                    _status = "starting";
                    _hint = "正在初始化 WASAPI Loopback…";
                    waitEv = new ManualResetEventSlim(false);
                    _settledEvent = waitEv;
                    var t = new Thread(delegate() { CaptureLoop(gen); });
                    t.IsBackground = true;
                    t.Name = "WasapiLoopbackWorker";
                    try { t.SetApartmentState(ApartmentState.MTA); } catch { }
                    _worker = t;
                    t.Start();
                }
            }

            if (!enabled)
            {
                if (toJoin != null && toJoin.IsAlive)
                {
                    try { toJoin.Join(400); } catch { }
                }
                Program.EmitEvent("{\"event\":\"audio_status\",\"status\":\"off\",\"hint\":"
                    + JsonUtil.Quote("已在设置中关闭「系统音频反应」") + "}");
            }
            else if (waitEv != null)
            {
                try { waitEv.Wait(350); } catch { }
                lock (_stateLock)
                {
                    if (_settledEvent == waitEv) _settledEvent = null;
                }
                try { waitEv.Dispose(); } catch { }
            }
        }

        public void Dispose()
        {
            _disposed = true;
            SetEnabled(false);
        }

        private bool IsActive(int gen)
        {
            return !_disposed && _enabled && _generation == gen;
        }

        private void CaptureLoop(int gen)
        {
            var sb = new StringBuilder(320);
            var bands = new int[BANDS];
            var smooth = new double[BANDS];

            while (IsActive(gen))
            {
                IMMDeviceEnumerator enumerator = null;
                IMMDevice device = null;
                IAudioClient audioClient = null;
                IAudioCaptureClient captureClient = null;
                IntPtr mixFormatPtr = IntPtr.Zero;

                try
                {
                    Type enumType = Type.GetTypeFromCLSID(CLSID_MMDeviceEnumerator);
                    enumerator = (IMMDeviceEnumerator)Activator.CreateInstance(enumType);

                    int hr = enumerator.GetDefaultAudioEndpoint(EDataFlowRender, ERoleConsole, out device);
                    if (hr != 0 || device == null)
                    {
                        hr = enumerator.GetDefaultAudioEndpoint(EDataFlowRender, ERoleMultimedia, out device);
                    }
                    if (hr != 0 || device == null)
                    {
                        SetStatus("unavailable", "未找到默认音频输出设备 (HR=0x" + hr.ToString("X8") + ")", true);
                        SleepInterruptible(1500, gen);
                        continue;
                    }

                    string activeDeviceId = "";
                    try { device.GetId(out activeDeviceId); } catch { }
                    string friendlyName = TryGetDeviceFriendlyName(device);

                    Guid iidClient = IID_IAudioClient;
                    object clientObj;
                    hr = device.Activate(ref iidClient, CLSCTX_ALL, IntPtr.Zero, out clientObj);
                    if (hr != 0 || clientObj == null)
                    {
                        SetStatus("unavailable", "无法激活 WASAPI IAudioClient (HR=0x" + hr.ToString("X8") + ")", true);
                        SleepInterruptible(1500, gen);
                        continue;
                    }
                    audioClient = (IAudioClient)clientObj;

                    hr = audioClient.GetMixFormat(out mixFormatPtr);
                    if (hr != 0 || mixFormatPtr == IntPtr.Zero)
                    {
                        SetStatus("unavailable", "无法读取混音格式 GetMixFormat (HR=0x" + hr.ToString("X8") + ")", true);
                        SleepInterruptible(1500, gen);
                        continue;
                    }

                    AudioFormatInfo fmt = ParseWaveFormat(mixFormatPtr);
                    if (!fmt.Supported)
                    {
                        SetStatus("unavailable", "不支持的音频格式: tag=" + fmt.FormatTag + " bits=" + fmt.BitsPerSample, true);
                        SleepInterruptible(2000, gen);
                        continue;
                    }

                    // 200ms loopback buffer (in 100ns units)
                    long bufferDuration = 200 * 10000L;
                    hr = audioClient.Initialize(
                        AUDCLNT_SHAREMODE_SHARED,
                        AUDCLNT_STREAMFLAGS_LOOPBACK,
                        bufferDuration,
                        0,
                        mixFormatPtr,
                        IntPtr.Zero);
                    if (hr != 0)
                    {
                        SetStatus("unavailable", "WASAPI Loopback 初始化失败 (HR=0x" + hr.ToString("X8") + ")", true);
                        SleepInterruptible(1500, gen);
                        continue;
                    }

                    Guid iidCapture = IID_IAudioCaptureClient;
                    object capObj;
                    hr = audioClient.GetService(ref iidCapture, out capObj);
                    if (hr != 0 || capObj == null)
                    {
                        SetStatus("unavailable", "无法获取 IAudioCaptureClient (HR=0x" + hr.ToString("X8") + ")", true);
                        SleepInterruptible(1500, gen);
                        continue;
                    }
                    captureClient = (IAudioCaptureClient)capObj;

                    hr = audioClient.Start();
                    if (hr != 0)
                    {
                        SetStatus("unavailable", "WASAPI Start 失败 (HR=0x" + hr.ToString("X8") + ")", true);
                        SleepInterruptible(1500, gen);
                        continue;
                    }

                    string hint = string.IsNullOrEmpty(friendlyName)
                        ? ("WASAPI Loopback (" + fmt.SampleRate + "Hz)")
                        : ("WASAPI Loopback: " + friendlyName);
                    SetStatus("running", hint, true);

                    int fftSize = fmt.SampleRate > 64000 ? 4096 : 2048;
                    float[] ring = new float[fftSize];
                    double[] hann = BuildHannWindow(fftSize);
                    double[] re = new double[fftSize];
                    double[] im = new double[fftSize];
                    int ringPos = 0;
                    bool ringFilled = false;

                    var sw = Stopwatch.StartNew();
                    long lastEmitMs = 0;
                    long lastAudioPacketMs = sw.ElapsedMilliseconds;
                    long lastDeviceCheckMs = sw.ElapsedMilliseconds;
                    byte[] rawScratch = new byte[65536];

                    while (IsActive(gen))
                    {
                        bool gotNonSilent = false;
                        bool deviceInvalidated = false;

                        while (IsActive(gen))
                        {
                            uint packetFrames;
                            hr = captureClient.GetNextPacketSize(out packetFrames);
                            if (hr == AUDCLNT_E_DEVICE_INVALIDATED || hr == AUDCLNT_E_SERVICE_NOT_RUNNING)
                            {
                                deviceInvalidated = true;
                                break;
                            }
                            if (hr != 0 || packetFrames == 0) break;

                            IntPtr dataPtr;
                            uint framesToRead;
                            uint flags;
                            ulong devPos;
                            ulong qpcPos;
                            hr = captureClient.GetBuffer(out dataPtr, out framesToRead, out flags, out devPos, out qpcPos);
                            if (hr == AUDCLNT_E_DEVICE_INVALIDATED || hr == AUDCLNT_E_SERVICE_NOT_RUNNING)
                            {
                                deviceInvalidated = true;
                                break;
                            }
                            if (hr != 0) break;

                            try
                            {
                                if (framesToRead > 0)
                                {
                                    bool isSilent = (flags & AUDCLNT_BUFFERFLAGS_SILENT) != 0 || dataPtr == IntPtr.Zero;
                                    if (isSilent)
                                    {
                                        for (uint f = 0; f < framesToRead; f++)
                                        {
                                            ring[ringPos] = 0f;
                                            ringPos = (ringPos + 1) & (fftSize - 1);
                                        }
                                        if (framesToRead >= (uint)fftSize) ringFilled = true;
                                    }
                                    else
                                    {
                                        int byteCount = (int)(framesToRead * (uint)fmt.BlockAlign);
                                        if (byteCount > rawScratch.Length) rawScratch = new byte[byteCount];
                                        Marshal.Copy(dataPtr, rawScratch, 0, byteCount);
                                        MixDownToRing(rawScratch, (int)framesToRead, fmt, ring, ref ringPos, fftSize);
                                        ringFilled = true;
                                        gotNonSilent = true;
                                    }
                                }
                            }
                            finally
                            {
                                captureClient.ReleaseBuffer(framesToRead);
                            }
                        }

                        if (deviceInvalidated)
                        {
                            break;
                        }

                        long nowMs = sw.ElapsedMilliseconds;
                        if (gotNonSilent)
                        {
                            lastAudioPacketMs = nowMs;
                        }
                        else if (nowMs - lastAudioPacketMs > 160)
                        {
                            // WASAPI loopback stops sending packets when no app outputs audio; decay smoothly to 0.
                            Array.Clear(ring, 0, ring.Length);
                        }

                        if (nowMs - lastEmitMs >= 50)
                        {
                            lastEmitMs = nowMs;
                            if (ringFilled && (nowMs - lastAudioPacketMs <= 220))
                            {
                                ComputeSpectrum(ring, ringPos, fftSize, fmt.SampleRate, hann, re, im, bands, smooth);
                            }
                            else
                            {
                                for (int b = 0; b < BANDS; b++)
                                {
                                    smooth[b] *= 0.55;
                                    if (smooth[b] < 0.8) smooth[b] = 0;
                                    bands[b] = (int)Math.Round(smooth[b]);
                                }
                            }

                            sb.Length = 0;
                            sb.Append("{\"event\":\"spectrum\",\"bands\":[");
                            for (int b = 0; b < BANDS; b++)
                            {
                                if (b > 0) sb.Append(',');
                                sb.Append(bands[b]);
                            }
                            sb.Append("]}");
                            Program.EmitEvent(sb.ToString());
                        }

                        // Periodically verify if default audio render device switched (e.g. headphones plugged in)
                        if (nowMs - lastDeviceCheckMs >= 2500)
                        {
                            lastDeviceCheckMs = nowMs;
                            IMMDevice curDev = null;
                            try
                            {
                                int hr2 = enumerator.GetDefaultAudioEndpoint(EDataFlowRender, ERoleConsole, out curDev);
                                if (hr2 == 0 && curDev != null)
                                {
                                    string curId = "";
                                    curDev.GetId(out curId);
                                    if (!string.IsNullOrEmpty(curId) && !string.IsNullOrEmpty(activeDeviceId) && curId != activeDeviceId)
                                    {
                                        break; // Rebind cleanly to the new default device
                                    }
                                }
                            }
                            catch { }
                            finally
                            {
                                SafeReleaseCom(curDev);
                            }
                        }

                        Thread.Sleep(15);
                    }
                }
                catch (Exception ex)
                {
                    if (IsActive(gen))
                    {
                        SetStatus("unavailable", "WASAPI 异常: " + ex.Message, true);
                        SleepInterruptible(1500, gen);
                    }
                }
                finally
                {
                    try { if (audioClient != null) audioClient.Stop(); } catch { }
                    if (mixFormatPtr != IntPtr.Zero)
                    {
                        try { Marshal.FreeCoTaskMem(mixFormatPtr); } catch { }
                    }
                    SafeReleaseCom(captureClient);
                    SafeReleaseCom(audioClient);
                    SafeReleaseCom(device);
                    SafeReleaseCom(enumerator);
                }
            }
        }

        private void SleepInterruptible(int totalMs, int gen)
        {
            int slept = 0;
            while (slept < totalMs && IsActive(gen))
            {
                int step = Math.Min(100, totalMs - slept);
                Thread.Sleep(step);
                slept += step;
            }
        }

        private static void SafeReleaseCom(object obj)
        {
            if (obj != null)
            {
                try { Marshal.ReleaseComObject(obj); } catch { }
            }
        }

        private static string TryGetDeviceFriendlyName(IMMDevice device)
        {
            IPropertyStore store = null;
            PROPVARIANT pv = new PROPVARIANT();
            try
            {
                int hr = device.OpenPropertyStore(STGM_READ, out store);
                if (hr != 0 || store == null) return "";
                PROPERTYKEY key = new PROPERTYKEY();
                key.fmtid = PKEY_Device_FriendlyName_FmtId;
                key.pid = 14;
                hr = store.GetValue(ref key, out pv);
                if (hr == 0 && pv.vt == 31 && pv.ptrVal != IntPtr.Zero) // VT_LPWSTR
                {
                    return Marshal.PtrToStringUni(pv.ptrVal) ?? "";
                }
            }
            catch { }
            finally
            {
                try { PropVariantClear(ref pv); } catch { }
                SafeReleaseCom(store);
            }
            return "";
        }

        private struct AudioFormatInfo
        {
            public bool Supported;
            public bool IsFloat;
            public ushort FormatTag;
            public int Channels;
            public int SampleRate;
            public int BitsPerSample;
            public int BlockAlign;
        }

        private static AudioFormatInfo ParseWaveFormat(IntPtr ptr)
        {
            var info = new AudioFormatInfo();
            ushort tag = (ushort)Marshal.ReadInt16(ptr, 0);
            ushort channels = (ushort)Marshal.ReadInt16(ptr, 2);
            int sampleRate = Marshal.ReadInt32(ptr, 4);
            ushort blockAlign = (ushort)Marshal.ReadInt16(ptr, 12);
            ushort bits = (ushort)Marshal.ReadInt16(ptr, 14);
            ushort cbSize = (ushort)Marshal.ReadInt16(ptr, 16);

            info.FormatTag = tag;
            info.Channels = Math.Max(1, (int)channels);
            info.SampleRate = Math.Max(8000, sampleRate);
            info.BitsPerSample = bits;
            info.BlockAlign = Math.Max(1, (int)blockAlign);

            if (tag == 3 && bits == 32)
            {
                info.IsFloat = true;
                info.Supported = true;
            }
            else if (tag == 1 && (bits == 16 || bits == 24 || bits == 32))
            {
                info.IsFloat = false;
                info.Supported = true;
            }
            else if (tag == 0xFFFE && cbSize >= 22)
            {
                byte[] guidBytes = new byte[16];
                Marshal.Copy(new IntPtr(ptr.ToInt64() + 24), guidBytes, 0, 16);
                var sub = new Guid(guidBytes);
                if (sub == KSDATAFORMAT_SUBTYPE_IEEE_FLOAT && bits == 32)
                {
                    info.IsFloat = true;
                    info.Supported = true;
                }
                else if (sub == KSDATAFORMAT_SUBTYPE_PCM && (bits == 16 || bits == 24 || bits == 32))
                {
                    info.IsFloat = false;
                    info.Supported = true;
                }
            }
            return info;
        }

        private static void MixDownToRing(byte[] raw, int frames, AudioFormatInfo fmt, float[] ring, ref int ringPos, int fftSize)
        {
            int ch = fmt.Channels;
            int mask = fftSize - 1;
            int offset = 0;
            int stride = fmt.BlockAlign;
            float invCh = 1.0f / ch;

            if (fmt.IsFloat && fmt.BitsPerSample == 32)
            {
                for (int f = 0; f < frames; f++)
                {
                    float sum = 0f;
                    int p = offset;
                    for (int c = 0; c < ch; c++)
                    {
                        sum += BitConverter.ToSingle(raw, p);
                        p += 4;
                    }
                    ring[ringPos] = sum * invCh;
                    ringPos = (ringPos + 1) & mask;
                    offset += stride;
                }
            }
            else if (fmt.BitsPerSample == 16)
            {
                for (int f = 0; f < frames; f++)
                {
                    float sum = 0f;
                    int p = offset;
                    for (int c = 0; c < ch; c++)
                    {
                        short s = (short)(raw[p] | (raw[p + 1] << 8));
                        sum += s / 32768.0f;
                        p += 2;
                    }
                    ring[ringPos] = sum * invCh;
                    ringPos = (ringPos + 1) & mask;
                    offset += stride;
                }
            }
            else if (fmt.BitsPerSample == 24)
            {
                for (int f = 0; f < frames; f++)
                {
                    float sum = 0f;
                    int p = offset;
                    for (int c = 0; c < ch; c++)
                    {
                        int v = raw[p] | (raw[p + 1] << 8) | (raw[p + 2] << 16);
                        if ((v & 0x800000) != 0) v |= unchecked((int)0xFF000000);
                        sum += v / 8388608.0f;
                        p += 3;
                    }
                    ring[ringPos] = sum * invCh;
                    ringPos = (ringPos + 1) & mask;
                    offset += stride;
                }
            }
            else if (fmt.BitsPerSample == 32)
            {
                for (int f = 0; f < frames; f++)
                {
                    float sum = 0f;
                    int p = offset;
                    for (int c = 0; c < ch; c++)
                    {
                        int v = BitConverter.ToInt32(raw, p);
                        sum += v / 2147483648.0f;
                        p += 4;
                    }
                    ring[ringPos] = sum * invCh;
                    ringPos = (ringPos + 1) & mask;
                    offset += stride;
                }
            }
        }

        private static double[] BuildHannWindow(int n)
        {
            var w = new double[n];
            double denom = n - 1;
            for (int i = 0; i < n; i++)
            {
                w[i] = 0.5 - 0.5 * Math.Cos((2.0 * Math.PI * i) / denom);
            }
            return w;
        }

        private static void ComputeSpectrum(
            float[] ring, int ringPos, int n, int sampleRate,
            double[] hann, double[] re, double[] im, int[] outBands, double[] smooth)
        {
            int mask = n - 1;
            for (int i = 0; i < n; i++)
            {
                re[i] = ring[(ringPos + i) & mask] * hann[i];
                im[i] = 0.0;
            }

            FftInPlace(re, im);

            int half = n / 2;
            // Cover ~30Hz to min(16kHz, 0.72 * Nyquist) with quadratic frequency spacing matching upstream.
            double nyquist = sampleRate * 0.5;
            double maxFreq = Math.Min(16000.0, nyquist * 0.72);
            double usable = (maxFreq / nyquist) * half;
            if (usable < BANDS + 4) usable = Math.Min(half - 2, BANDS + 4);
            int lo = Math.Max(1, (int)Math.Round(30.0 / (nyquist / half)));

            for (int b = 0; b < BANDS; b++)
            {
                double t0 = (double)b / BANDS;
                double t1 = (double)(b + 1) / BANDS;
                int f0 = lo + (int)Math.Floor(usable * t0 * t0);
                int f1 = Math.Max(f0 + 1, lo + (int)Math.Floor(usable * t1 * t1));
                if (f0 >= half) f0 = half - 1;
                if (f1 > half) f1 = half;

                double peak = 0.0;
                for (int f = f0; f < f1; f++)
                {
                    double mag = Math.Sqrt(re[f] * re[f] + im[f] * im[f]) / n;
                    if (mag > peak) peak = mag;
                }

                double db = 20.0 * Math.Log10(Math.Max(peak, 1e-7));
                double norm = (db + 70.0) / 70.0;
                if (norm < 0.0) norm = 0.0;
                if (norm > 1.0) norm = 1.0;
                double rawVal = norm * 255.0;

                // Fast attack, smooth decay for crisp visual response
                double prev = smooth[b];
                double next = rawVal >= prev ? (prev * 0.25 + rawVal * 0.75) : (prev * 0.65 + rawVal * 0.35);
                if (next < 0.5) next = 0.0;
                smooth[b] = next;
                int v = (int)Math.Round(next);
                if (v < 0) v = 0;
                if (v > 255) v = 255;
                outBands[b] = v;
            }
        }

        private static void FftInPlace(double[] re, double[] im)
        {
            int n = re.Length;
            for (int i = 1, j = 0; i < n; i++)
            {
                int bit = n >> 1;
                for (; (j & bit) != 0; bit >>= 1) j ^= bit;
                j ^= bit;
                if (i < j)
                {
                    double tr = re[i]; re[i] = re[j]; re[j] = tr;
                    double ti = im[i]; im[i] = im[j]; im[j] = ti;
                }
            }
            for (int len = 2; len <= n; len <<= 1)
            {
                double ang = (-2.0 * Math.PI) / len;
                double wr = Math.Cos(ang);
                double wi = Math.Sin(ang);
                int half = len >> 1;
                for (int i = 0; i < n; i += len)
                {
                    double cwr = 1.0;
                    double cwi = 0.0;
                    for (int k = 0; k < half; k++)
                    {
                        int a = i + k;
                        int b = a + half;
                        double ur = re[a];
                        double ui = im[a];
                        double vr = re[b] * cwr - im[b] * cwi;
                        double vi = re[b] * cwi + im[b] * cwr;
                        re[a] = ur + vr;
                        im[a] = ui + vi;
                        re[b] = ur - vr;
                        im[b] = ui - vi;
                        double nwr = cwr * wr - cwi * wi;
                        cwi = cwr * wi + cwi * wr;
                        cwr = nwr;
                    }
                }
            }
        }

        // Core Audio COM Interop Definitions
        [ComImport]
        [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IMMDeviceEnumerator
        {
            [PreserveSig] int EnumAudioEndpoints(int dataFlow, int dwStateMask, out IntPtr ppDevices);
            [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice ppEndpoint);
            [PreserveSig] int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string pwstrId, out IMMDevice ppDevice);
            [PreserveSig] int RegisterEndpointNotificationCallback(IntPtr pClient);
            [PreserveSig] int UnregisterEndpointNotificationCallback(IntPtr pClient);
        }

        [ComImport]
        [Guid("D666063F-1587-4E43-81F1-B948E807363F")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IMMDevice
        {
            [PreserveSig] int Activate(ref Guid iid, int dwClsCtx, IntPtr pActivationParams, [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface);
            [PreserveSig] int OpenPropertyStore(int stgmAccess, out IPropertyStore ppProperties);
            [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string ppstrId);
            [PreserveSig] int GetState(out int pdwState);
        }

        [ComImport]
        [Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IPropertyStore
        {
            [PreserveSig] int GetCount(out uint cProps);
            [PreserveSig] int GetAt(uint iProp, out PROPERTYKEY pkey);
            [PreserveSig] int GetValue(ref PROPERTYKEY key, out PROPVARIANT pv);
        }

        [ComImport]
        [Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IAudioClient
        {
            [PreserveSig] int Initialize(int shareMode, uint streamFlags, long hnsBufferDuration, long hnsPeriodicity, IntPtr pFormat, IntPtr audioSessionGuid);
            [PreserveSig] int GetBufferSize(out uint numBufferFrames);
            [PreserveSig] int GetStreamLatency(out long phnsLatency);
            [PreserveSig] int GetCurrentPadding(out uint numPaddingFrames);
            [PreserveSig] int IsFormatSupported(int shareMode, IntPtr pFormat, out IntPtr ppClosestMatch);
            [PreserveSig] int GetMixFormat(out IntPtr ppDeviceFormat);
            [PreserveSig] int GetDevicePeriod(out long phnsDefaultDevicePeriod, out long phnsMinimumDevicePeriod);
            [PreserveSig] int Start();
            [PreserveSig] int Stop();
            [PreserveSig] int Reset();
            [PreserveSig] int SetEventHandle(IntPtr eventHandle);
            [PreserveSig] int GetService(ref Guid riid, [MarshalAs(UnmanagedType.IUnknown)] out object ppv);
        }

        [ComImport]
        [Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IAudioCaptureClient
        {
            [PreserveSig] int GetBuffer(out IntPtr ppData, out uint pNumFramesToRead, out uint pdwFlags, out ulong pu64DevicePosition, out ulong pu64QPCPosition);
            [PreserveSig] int ReleaseBuffer(uint numFramesRead);
            [PreserveSig] int GetNextPacketSize(out uint pNumFramesInNextPacket);
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct PROPERTYKEY
        {
            public Guid fmtid;
            public uint pid;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct PROPVARIANT
        {
            public ushort vt;
            public ushort wReserved1;
            public ushort wReserved2;
            public ushort wReserved3;
            public IntPtr ptrVal;
            public IntPtr ptrVal2;
        }

        [DllImport("ole32.dll")]
        private static extern int PropVariantClear(ref PROPVARIANT pvar);
    }

    // =========================================================================
    // Subsystem 2: Windows GSMTC Now Playing + Artwork + Transport Controls
    // =========================================================================
    internal sealed class SmtcNowPlayingEngine : IDisposable
    {
        private readonly string _cacheDir;
        private readonly object _lock = new object();
        private volatile bool _disposed = false;
        private Thread _pollThread = null;

        private string _status = "idle";
        private string _hint = "";
        private string _lastTrackKey = "";
        private string _lastArtworkPath = "";
        private string _lastArtworkMime = "";
        private string _lastArtworkBase64 = "";
        private string _lastEmittedDigest = "";

#if HAS_WINRT_SMTC
        private GlobalSystemMediaTransportControlsSessionManager _sessionManager = null;
        public bool IsCompiledSupported { get { return true; } }
#else
        public bool IsCompiledSupported { get { return false; } }
#endif

        public SmtcNowPlayingEngine(string cacheDir)
        {
            _cacheDir = cacheDir ?? "";
#if !HAS_WINRT_SMTC
            _status = "unavailable";
            _hint = "WinRT WinMetadata 不可用，无法启用 Windows SMTC";
#endif
        }

        public void GetStatus(out string status, out string hint)
        {
            lock (_lock)
            {
                status = _status;
                hint = _hint;
            }
        }

        public void StartBackgroundPolling()
        {
#if HAS_WINRT_SMTC
            lock (_lock)
            {
                if (_disposed || _pollThread != null) return;
                _pollThread = new Thread(PollLoop);
                _pollThread.IsBackground = true;
                _pollThread.Name = "SmtcPollWorker";
                try { _pollThread.SetApartmentState(ApartmentState.MTA); } catch { }
                _pollThread.Start();
            }
#endif
        }

        public void Dispose()
        {
            _disposed = true;
            Thread t = _pollThread;
            _pollThread = null;
            if (t != null && t.IsAlive)
            {
                try { t.Join(300); } catch { }
            }
        }

        private void PollLoop()
        {
            int tick = 0;
            while (!_disposed)
            {
                try
                {
                    string st;
                    string hint;
                    string mediaJson = QueryNowJson(out st, out hint, false);
                    string digest = st + "|" + hint + "|" + mediaJson;
                    bool hasMedia = mediaJson != "null";
                    // Emit immediately on any change, or every tick while active media is playing
                    if (digest != _lastEmittedDigest || (hasMedia && (tick % 2 == 0)))
                    {
                        _lastEmittedDigest = digest;
                        Program.EmitEvent("{\"event\":\"now_playing\",\"status\":" + JsonUtil.Quote(st)
                            + ",\"hint\":" + JsonUtil.Quote(hint) + ",\"media\":" + mediaJson + "}");
                    }
                }
                catch { }
                tick++;
                for (int i = 0; i < 10 && !_disposed; i++)
                {
                    Thread.Sleep(100);
                }
            }
        }

#if HAS_WINRT_SMTC
        private static T AwaitOp<T>(IAsyncOperation<T> op, int timeoutMs)
        {
            if (op == null) return default(T);
            var ev = new ManualResetEventSlim(false);
            bool disposed = false;
            object gate = new object();
            try
            {
                op.Completed = delegate(IAsyncOperation<T> info, AsyncStatus status)
                {
                    lock (gate)
                    {
                        if (!disposed)
                        {
                            try { ev.Set(); } catch { }
                        }
                    }
                };
                if (op.Status == AsyncStatus.Started)
                {
                    if (!ev.Wait(timeoutMs))
                    {
                        try { op.Cancel(); } catch { }
                        throw new TimeoutException("WinRT operation timed out");
                    }
                }
                if (op.Status == AsyncStatus.Completed) return op.GetResults();
                if (op.Status == AsyncStatus.Error)
                {
                    Exception err = op.ErrorCode;
                    throw (err != null ? err : new Exception("WinRT operation failed"));
                }
                return default(T);
            }
            finally
            {
                lock (gate)
                {
                    disposed = true;
                    try { ev.Dispose(); } catch { }
                }
            }
        }

        private GlobalSystemMediaTransportControlsSessionManager EnsureManager()
        {
            if (_sessionManager != null) return _sessionManager;
            _sessionManager = AwaitOp(GlobalSystemMediaTransportControlsSessionManager.RequestAsync(), 4000);
            return _sessionManager;
        }

        private GlobalSystemMediaTransportControlsSession PickSession(GlobalSystemMediaTransportControlsSessionManager mgr)
        {
            if (mgr == null) return null;
            GlobalSystemMediaTransportControlsSession cur = null;
            try { cur = mgr.GetCurrentSession(); } catch { }
            if (cur != null) return cur;

            try
            {
                var list = mgr.GetSessions();
                if (list == null || list.Count == 0) return null;
                GlobalSystemMediaTransportControlsSession best = null;
                for (int i = 0; i < list.Count; i++)
                {
                    var s = list[i];
                    if (s == null) continue;
                    var pb = s.GetPlaybackInfo();
                    if (pb != null && pb.PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing)
                    {
                        return s;
                    }
                    if (best == null) best = s;
                }
                return best;
            }
            catch
            {
                return null;
            }
        }

        public string QueryNowJson(out string status, out string hint, bool includeBase64OnRequest)
        {
            lock (_lock)
            {
                try
                {
                    var mgr = EnsureManager();
                    var session = PickSession(mgr);
                    if (session == null)
                    {
                        _status = "running";
                        _hint = "Windows SMTC 就绪（当前无媒体播放）";
                        _lastTrackKey = "";
                        _lastArtworkPath = "";
                        _lastArtworkMime = "";
                        _lastArtworkBase64 = "";
                        status = _status;
                        hint = _hint;
                        return "null";
                    }

                    var props = AwaitOp(session.TryGetMediaPropertiesAsync(), 2500);
                    var pb = session.GetPlaybackInfo();
                    var tl = session.GetTimelineProperties();

                    string title = props != null ? (props.Title ?? "").Trim() : "";
                    string artist = props != null ? (props.Artist ?? "").Trim() : "";
                    string album = props != null ? (props.AlbumTitle ?? "").Trim() : "";
                    string albumArtist = props != null ? (props.AlbumArtist ?? "").Trim() : "";
                    string sourceAppId = session.SourceAppUserModelId ?? "";
                    string appName = FriendlyAppName(sourceAppId);

                    if (title.Length == 0 && artist.Length == 0)
                    {
                        _status = "running";
                        _hint = "Windows SMTC 就绪（无曲目信息）";
                        status = _status;
                        hint = _hint;
                        return "null";
                    }

                    var pbStatus = pb != null
                        ? pb.PlaybackStatus
                        : GlobalSystemMediaTransportControlsSessionPlaybackStatus.Stopped;
                    bool playing = pbStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing;
                    bool paused = pbStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Paused;
                    int stateCode = playing ? 1 : (paused ? 2 : 0);
                    string pbStateStr = playing ? "playing" : (paused ? "paused" : "stopped");

                    double rate = 1.0;
                    if (pb != null && pb.PlaybackRate.HasValue && pb.PlaybackRate.Value > 0)
                    {
                        rate = pb.PlaybackRate.Value;
                    }
                    bool shuffle = pb != null && pb.IsShuffleActive.HasValue && pb.IsShuffleActive.Value;
                    string loopMode = "none";
                    if (pb != null && pb.AutoRepeatMode.HasValue)
                    {
                        if (pb.AutoRepeatMode.Value == MediaPlaybackAutoRepeatMode.Track) loopMode = "track";
                        else if (pb.AutoRepeatMode.Value == MediaPlaybackAutoRepeatMode.List) loopMode = "list";
                    }

                    long nowUnixMs = ToUnixTimeMs(DateTimeOffset.UtcNow);
                    long durMs = 0;
                    long posMs = 0;
                    long updatedAtMs = nowUnixMs;
                    if (tl != null)
                    {
                        TimeSpan start = tl.StartTime;
                        TimeSpan end = tl.EndTime;
                        TimeSpan pos = tl.Position;
                        if (end > start) durMs = (long)(end - start).TotalMilliseconds;
                        else if (end.TotalMilliseconds > 0) durMs = (long)end.TotalMilliseconds;
                        if (pos >= start) posMs = (long)(pos - start).TotalMilliseconds;
                        else if (pos.TotalMilliseconds > 0) posMs = (long)pos.TotalMilliseconds;

                        DateTimeOffset lu = tl.LastUpdatedTime;
                        if (lu.Year >= 2000)
                        {
                            long luMs = ToUnixTimeMs(lu);
                            if (luMs > 0 && luMs <= nowUnixMs + 2000 && (nowUnixMs - luMs) < 6 * 3600 * 1000L)
                            {
                                updatedAtMs = luMs;
                                if (playing)
                                {
                                    posMs += (long)((nowUnixMs - luMs) * rate);
                                    updatedAtMs = nowUnixMs;
                                }
                            }
                        }
                        if (posMs < 0) posMs = 0;
                        if (durMs > 0 && posMs > durMs) posMs = durMs;
                    }

                    // Artwork extraction ONLY when track changes!
                    string trackKey = sourceAppId + "|" + title + "|" + artist + "|" + album;
                    bool trackChanged = (trackKey != _lastTrackKey);
                    if (trackChanged)
                    {
                        _lastTrackKey = trackKey;
                        _lastArtworkPath = "";
                        _lastArtworkMime = "";
                        _lastArtworkBase64 = "";
                        if (props != null && props.Thumbnail != null)
                        {
                            ExtractArtwork(props.Thumbnail, trackKey);
                        }
                    }

                    bool hasArtwork = !string.IsNullOrEmpty(_lastArtworkPath) || !string.IsNullOrEmpty(_lastArtworkBase64);
                    _status = "running";
                    _hint = string.IsNullOrEmpty(appName) ? "Windows SMTC" : ("Windows SMTC (" + appName + ")");
                    status = _status;
                    hint = _hint;

                    var sb = new StringBuilder(512);
                    sb.Append('{');
                    sb.Append("\"hasMedia\":true");
                    sb.Append(",\"title\":").Append(JsonUtil.Quote(title));
                    sb.Append(",\"artist\":").Append(JsonUtil.Quote(artist));
                    sb.Append(",\"album\":").Append(JsonUtil.Quote(album));
                    sb.Append(",\"albumArtist\":").Append(JsonUtil.Quote(albumArtist));
                    sb.Append(",\"playing\":").Append(playing ? "true" : "false");
                    sb.Append(",\"state\":").Append(stateCode);
                    sb.Append(",\"playbackStatus\":").Append(JsonUtil.Quote(pbStateStr));
                    sb.Append(",\"position\":").Append((posMs / 1000.0).ToString("0.###", CultureInfo.InvariantCulture));
                    sb.Append(",\"duration\":").Append((durMs / 1000.0).ToString("0.###", CultureInfo.InvariantCulture));
                    sb.Append(",\"positionMs\":").Append(posMs);
                    sb.Append(",\"durationMs\":").Append(durMs);
                    sb.Append(",\"rate\":").Append(rate.ToString("0.###", CultureInfo.InvariantCulture));
                    sb.Append(",\"updatedAtMs\":").Append(updatedAtMs);
                    sb.Append(",\"shuffle\":").Append(shuffle ? "true" : "false");
                    sb.Append(",\"loopMode\":").Append(JsonUtil.Quote(loopMode));
                    sb.Append(",\"appName\":").Append(JsonUtil.Quote(appName));
                    sb.Append(",\"sourceAppId\":").Append(JsonUtil.Quote(sourceAppId));
                    sb.Append(",\"hasArtwork\":").Append(hasArtwork ? "true" : "false");
                    sb.Append(",\"artworkKey\":").Append(JsonUtil.Quote(_lastTrackKey));
                    sb.Append(",\"artworkMime\":").Append(JsonUtil.Quote(_lastArtworkMime));
                    sb.Append(",\"artworkPath\":").Append(JsonUtil.Quote(_lastArtworkPath));
                    if ((trackChanged || includeBase64OnRequest) && string.IsNullOrEmpty(_cacheDir) && !string.IsNullOrEmpty(_lastArtworkBase64))
                    {
                        sb.Append(",\"artworkBase64\":").Append(JsonUtil.Quote(_lastArtworkBase64));
                    }
                    sb.Append('}');
                    return sb.ToString();
                }
                catch (Exception ex)
                {
                    _sessionManager = null;
                    _status = "unavailable";
                    _hint = "Windows SMTC 查询失败: " + ex.Message;
                    status = _status;
                    hint = _hint;
                    return "null";
                }
            }
        }

        private void ExtractArtwork(IRandomAccessStreamReference thumbRef, string trackKey)
        {
            const uint MaxBytes = 10 * 1024 * 1024;
            try
            {
                using (IRandomAccessStreamWithContentType stream = AwaitOp(thumbRef.OpenReadAsync(), 2500))
                {
                    if (stream == null || stream.Size == 0 || stream.Size > MaxBytes) return;
                    uint size = (uint)stream.Size;
                    byte[] bytes = new byte[size];
                    using (IInputStream input = stream.GetInputStreamAt(0))
                    using (DataReader reader = new DataReader(input))
                    {
                        uint loaded = AwaitOp(reader.LoadAsync(size), 2500);
                        if (loaded == 0) return;
                        if (loaded < size) bytes = new byte[loaded];
                        reader.ReadBytes(bytes);
                    }

                    string mime;
                    string ext;
                    SniffImage(bytes, stream.ContentType, out mime, out ext);
                    if (string.IsNullOrEmpty(mime)) return;

                    _lastArtworkMime = mime;
                    if (!string.IsNullOrEmpty(_cacheDir))
                    {
                        string artDir = Path.Combine(_cacheDir, "artwork");
                        Directory.CreateDirectory(artDir);
                        string target = Path.Combine(artDir, "now-playing." + ext);
                        string tmp = target + "." + Process.GetCurrentProcess().Id + ".tmp";
                        File.WriteAllBytes(tmp, bytes);
                        if (File.Exists(target))
                        {
                            try { File.Delete(target); } catch { }
                        }
                        File.Move(tmp, target);
                        _lastArtworkPath = target;
                    }
                    else if (bytes.Length <= 2 * 1024 * 1024)
                    {
                        _lastArtworkBase64 = Convert.ToBase64String(bytes);
                    }
                }
            }
            catch
            {
                _lastArtworkPath = "";
                _lastArtworkMime = "";
                _lastArtworkBase64 = "";
            }
        }

        public bool Control(string action, out bool accepted, out string error, out string mediaJson)
        {
            accepted = false;
            error = null;
            mediaJson = "null";

            string norm = NormalizeControlAction(action);
            if (string.IsNullOrEmpty(norm))
            {
                error = "unknown-action";
                return false;
            }

            lock (_lock)
            {
                try
                {
                    var mgr = EnsureManager();
                    var session = PickSession(mgr);
                    if (session == null)
                    {
                        error = "no-active-session";
                        return false;
                    }

                    IAsyncOperation<bool> op = null;
                    if (norm == "play") op = session.TryPlayAsync();
                    else if (norm == "pause") op = session.TryPauseAsync();
                    else if (norm == "toggle") op = session.TryTogglePlayPauseAsync();
                    else if (norm == "next") op = session.TrySkipNextAsync();
                    else if (norm == "previous") op = session.TrySkipPreviousAsync();

                    if (op == null)
                    {
                        error = "unsupported-action";
                        return false;
                    }

                    accepted = AwaitOp(op, 3000);
                }
                catch (Exception ex)
                {
                    error = ex.Message;
                    return false;
                }
            }

            // Brief wait so player updates playback state before we snapshot
            Thread.Sleep(120);
            string st, hint;
            mediaJson = QueryNowJson(out st, out hint, false);
            return true;
        }
#else
        public string QueryNowJson(out string status, out string hint, bool includeBase64OnRequest)
        {
            status = _status;
            hint = _hint;
            return "null";
        }

        public bool Control(string action, out bool accepted, out string error, out string mediaJson)
        {
            accepted = false;
            error = "smtc-unavailable";
            mediaJson = "null";
            return false;
        }
#endif

        private static readonly DateTimeOffset UnixEpoch = new DateTimeOffset(1970, 1, 1, 0, 0, 0, TimeSpan.Zero);

        private static long ToUnixTimeMs(DateTimeOffset dto)
        {
            return (long)(dto.ToUniversalTime() - UnixEpoch).TotalMilliseconds;
        }

        private static string NormalizeControlAction(string raw)
        {
            if (string.IsNullOrEmpty(raw)) return "";
            string a = raw.Trim().ToLowerInvariant();
            if (a == "play") return "play";
            if (a == "pause") return "pause";
            if (a == "toggle" || a == "playpause" || a == "play-pause") return "toggle";
            if (a == "next" || a == "skipnext" || a == "skip-next") return "next";
            if (a == "previous" || a == "prev" || a == "skipprevious" || a == "skip-previous") return "previous";
            return "";
        }

        private static void SniffImage(byte[] data, string contentType, out string mime, out string ext)
        {
            mime = "";
            ext = "jpg";
            if (data == null || data.Length < 4) return;

            if (data[0] == 0x89 && data[1] == 0x50 && data[2] == 0x4E && data[3] == 0x47)
            {
                mime = "image/png"; ext = "png"; return;
            }
            if (data[0] == 0xFF && data[1] == 0xD8 && data[2] == 0xFF)
            {
                mime = "image/jpeg"; ext = "jpg"; return;
            }
            if (data.Length >= 12 && data[0] == 0x52 && data[1] == 0x49 && data[2] == 0x46 && data[3] == 0x46
                && data[8] == 0x57 && data[9] == 0x45 && data[10] == 0x42 && data[11] == 0x50)
            {
                mime = "image/webp"; ext = "webp"; return;
            }
            if (data[0] == 0x47 && data[1] == 0x49 && data[2] == 0x46 && data[3] == 0x38)
            {
                mime = "image/gif"; ext = "gif"; return;
            }
            if (data[0] == 0x42 && data[1] == 0x4D)
            {
                mime = "image/bmp"; ext = "bmp"; return;
            }
            if (!string.IsNullOrEmpty(contentType) && contentType.StartsWith("image/", StringComparison.OrdinalIgnoreCase))
            {
                string ct = contentType.ToLowerInvariant();
                if (ct.Contains("png")) { mime = "image/png"; ext = "png"; }
                else if (ct.Contains("webp")) { mime = "image/webp"; ext = "webp"; }
                else if (ct.Contains("gif")) { mime = "image/gif"; ext = "gif"; }
                else if (ct.Contains("bmp")) { mime = "image/bmp"; ext = "bmp"; }
                else { mime = "image/jpeg"; ext = "jpg"; }
            }
        }

        private static string FriendlyAppName(string aumid)
        {
            if (string.IsNullOrEmpty(aumid)) return "";
            string s = aumid.Trim();
            string low = s.ToLowerInvariant();
            if (low.Contains("spotify")) return "Spotify";
            if (low.Contains("cloudmusic")) return "网易云音乐";
            if (low.Contains("qqmusic")) return "QQ音乐";
            if (low.Contains("sodamusic")) return "汽水音乐";
            if (low.Contains("kugou")) return "酷狗音乐";
            if (low.Contains("kuwo")) return "酷我音乐";
            if (low.Contains("applemusic") || low.Contains("appleinc.applemusic")) return "Apple Music";
            if (low.Contains("zunemusic") || low.Contains("mediaplayer")) return "Media Player";
            if (low.Contains("foobar2000")) return "foobar2000";
            if (low.Contains("potplayer")) return "PotPlayer";
            if (low.Contains("vlc")) return "VLC";
            if (low.Contains("msedge")) return "Edge";
            if (low.Contains("chrome")) return "Chrome";
            if (low.Contains("firefox")) return "Firefox";
            if (low.Contains("bilibili")) return "Bilibili";

            int bang = s.IndexOf('!');
            if (bang > 0) s = s.Substring(0, bang);
            int under = s.IndexOf('_');
            if (under > 0) s = s.Substring(0, under);
            if (s.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) s = s.Substring(0, s.Length - 4);
            int slash = Math.Max(s.LastIndexOf('\\'), s.LastIndexOf('/'));
            if (slash >= 0 && slash + 1 < s.Length) s = s.Substring(slash + 1);
            return s;
        }
    }

    // =========================================================================
    // Subsystem 3: Native Windows Occlusion Probe (Win32 + DWM Z-Order)
    // =========================================================================
    internal struct OcclusionResult
    {
        public bool Occluded;
        public string Reason;
        public int WindowCount;
        public double Coverage;
        public string Occluder;
    }

    internal static class Win32Occlusion
    {
        private const int DWMWA_EXTENDED_FRAME_BOUNDS = 9;
        private const int DWMWA_CLOAKED = 14;
        private const int GWL_EXSTYLE = -20;
        private const long WS_EX_TOOLWINDOW = 0x00000080L;
        private const long WS_EX_TRANSPARENT = 0x00000020L;
        private const long WS_EX_LAYERED = 0x00080000L;
        private const uint LWA_COLORKEY = 0x00000001;
        private const uint LWA_ALPHA = 0x00000002;
        private const uint MONITOR_DEFAULTTONEAREST = 2;
        private const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
        private const uint SPI_GETSCREENSAVERRUNNING = 0x0072;
        private const uint GW_OWNER = 4;

        private struct WindowEntry
        {
            public IntPtr Hwnd;
            public uint Pid;
            public string ProcessName;
            public string ClassName;
            public RECT Rect;
            public bool Iconic;
            public bool Cloaked;
            public bool Visible;
            public bool IsOpaqueOccluder;
        }

        public static OcclusionResult Probe(string targetProcessName)
        {
            var result = new OcclusionResult();
            result.Occluded = false;
            result.Reason = "visible";
            result.WindowCount = 0;
            result.Coverage = 0.0;
            result.Occluder = "";

            string normTarget = NormalizeProcName(targetProcessName);
            if (string.IsNullOrEmpty(normTarget)) normTarget = "antigravity";

            // 1. Check screensaver
            bool ssRunning = false;
            try
            {
                if (SystemParametersInfo(SPI_GETSCREENSAVERRUNNING, 0, ref ssRunning, 0) && ssRunning)
                {
                    result.Occluded = true;
                    result.Reason = "screensaver";
                    result.Coverage = 1.0;
                    return result;
                }
            }
            catch { }

            var pidCache = new Dictionary<uint, string>();
            var zOrder = new List<WindowEntry>(64);
            var targetIndices = new List<int>(4);

            EnumWindows(delegate(IntPtr hwnd, IntPtr lParam)
            {
                if (!IsWindowVisible(hwnd)) return true;

                uint pid;
                GetWindowThreadProcessId(hwnd, out pid);
                if (pid == 0) return true;

                string procName = GetProcessNameCached(pid, pidCache);
                string cls = GetWindowClassName(hwnd);
                bool iconic = IsIconic(hwnd);
                bool cloaked = IsWindowCloaked(hwnd);
                long exStyle = GetWindowLongPtrCompat(hwnd, GWL_EXSTYLE).ToInt64();

                bool isTarget = string.Equals(procName, normTarget, StringComparison.OrdinalIgnoreCase);

                RECT rc;
                bool hasRect = GetEffectiveRect(hwnd, out rc);
                int w = hasRect ? (rc.Right - rc.Left) : 0;
                int h = hasRect ? (rc.Bottom - rc.Top) : 0;

                // For target main windows: skip owned popups/tool windows or tiny invisible helpers
                if (isTarget)
                {
                    bool isTool = (exStyle & WS_EX_TOOLWINDOW) != 0;
                    bool hasOwner = GetWindow(hwnd, GW_OWNER) != IntPtr.Zero;
                    if (!isTool && !hasOwner && (iconic || (hasRect && w >= 200 && h >= 150)))
                    {
                        var entry = new WindowEntry();
                        entry.Hwnd = hwnd;
                        entry.Pid = pid;
                        entry.ProcessName = procName;
                        entry.ClassName = cls;
                        entry.Rect = rc;
                        entry.Iconic = iconic;
                        entry.Cloaked = cloaked;
                        entry.Visible = true;
                        entry.IsOpaqueOccluder = false;
                        targetIndices.Add(zOrder.Count);
                        zOrder.Add(entry);
                        return true;
                    }
                    // Other windows belonging to target process do not occlude target
                    return true;
                }

                // Potential occluder above target
                if (!hasRect || iconic || cloaked || w < 60 || h < 60) return true;
                if (IsIgnoredShellClass(cls)) return true;
                if ((exStyle & WS_EX_TOOLWINDOW) != 0 || (exStyle & WS_EX_TRANSPARENT) != 0) return true;

                if ((exStyle & WS_EX_LAYERED) != 0)
                {
                    uint crKey;
                    byte alpha;
                    uint flags;
                    if (!GetLayeredWindowAttributes(hwnd, out crKey, out alpha, out flags))
                    {
                        // Per-pixel alpha UpdateLayeredWindow (translucent HUD/widget overlay)
                        return true;
                    }
                    if ((flags & LWA_COLORKEY) != 0) return true;
                    if ((flags & LWA_ALPHA) != 0 && alpha < 245) return true;
                }

                var occEntry = new WindowEntry();
                occEntry.Hwnd = hwnd;
                occEntry.Pid = pid;
                occEntry.ProcessName = procName;
                occEntry.ClassName = cls;
                occEntry.Rect = rc;
                occEntry.Iconic = false;
                occEntry.Cloaked = false;
                occEntry.Visible = true;
                occEntry.IsOpaqueOccluder = true;
                zOrder.Add(occEntry);
                return true;
            }, IntPtr.Zero);

            result.WindowCount = targetIndices.Count;
            if (targetIndices.Count == 0)
            {
                result.Occluded = false;
                result.Reason = "window_not_found";
                return result;
            }

            // If ANY target window is visible and not occluded, the app is visible!
            string lastOccludedReason = "covered";
            string lastOccluder = "";
            double minCoverage = 1.0;

            for (int t = 0; t < targetIndices.Count; t++)
            {
                int idx = targetIndices[t];
                WindowEntry win = zOrder[idx];

                if (win.Iconic)
                {
                    lastOccludedReason = "minimized";
                    continue;
                }
                if (win.Cloaked)
                {
                    lastOccludedReason = "cloaked";
                    continue;
                }

                // Clip target rect to its monitor so off-screen borders don't look "uncovered"
                RECT monRect;
                RECT clipped = ClipToMonitor(win.Hwnd, win.Rect, out monRect);
                int cw = clipped.Right - clipped.Left;
                int ch = clipped.Bottom - clipped.Top;
                if (cw <= 0 || ch <= 0)
                {
                    lastOccludedReason = "offscreen";
                    continue;
                }

                // Collect opaque occluders ABOVE this window in Z-order (indices < idx)
                var above = new List<WindowEntry>(16);
                for (int j = 0; j < idx; j++)
                {
                    WindowEntry cand = zOrder[j];
                    if (!cand.IsOpaqueOccluder) continue;
                    if (cand.Pid == win.Pid) continue;
                    if (RectsIntersect(clipped, cand.Rect))
                    {
                        above.Add(cand);
                    }
                }

                if (above.Count == 0)
                {
                    result.Occluded = false;
                    result.Reason = "visible";
                    result.Coverage = 0.0;
                    result.Occluder = "";
                    return result;
                }

                // 16x16 grid coverage sampling (256 points, handles both single maximized & multi-window tiling)
                const int Grid = 16;
                int coveredPts = 0;
                int totalPts = Grid * Grid;
                string topOccluder = "";
                bool coveredByFullscreen = false;

                for (int gy = 0; gy < Grid; gy++)
                {
                    int py = clipped.Top + (int)(((gy + 0.5) / Grid) * ch);
                    for (int gx = 0; gx < Grid; gx++)
                    {
                        int px = clipped.Left + (int)(((gx + 0.5) / Grid) * cw);
                        for (int k = 0; k < above.Count; k++)
                        {
                            RECT r = above[k].Rect;
                            if (px >= r.Left && px < r.Right && py >= r.Top && py < r.Bottom)
                            {
                                coveredPts++;
                                if (topOccluder.Length == 0)
                                {
                                    topOccluder = above[k].ProcessName;
                                    if (RectCovers(r, monRect, 8))
                                    {
                                        coveredByFullscreen = true;
                                    }
                                }
                                break;
                            }
                        }
                    }
                }

                double coverage = (double)coveredPts / totalPts;
                if (coverage < minCoverage) minCoverage = coverage;

                if (coverage < 0.98)
                {
                    result.Occluded = false;
                    result.Reason = "visible";
                    result.Coverage = coverage;
                    result.Occluder = topOccluder;
                    return result;
                }

                lastOccludedReason = coveredByFullscreen ? "fullscreen" : "covered";
                lastOccluder = topOccluder;
            }

            result.Occluded = true;
            result.Reason = lastOccludedReason;
            result.Coverage = minCoverage;
            result.Occluder = lastOccluder;
            return result;
        }

        private static string NormalizeProcName(string name)
        {
            if (string.IsNullOrEmpty(name)) return "";
            string s = name.Trim();
            if (s.EndsWith(".exe", StringComparison.OrdinalIgnoreCase))
            {
                s = s.Substring(0, s.Length - 4);
            }
            return s;
        }

        private static string GetProcessNameCached(uint pid, Dictionary<uint, string> cache)
        {
            string cached;
            if (cache.TryGetValue(pid, out cached)) return cached;

            string resolved = "";
            IntPtr hProc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
            if (hProc != IntPtr.Zero)
            {
                try
                {
                    var sb = new StringBuilder(512);
                    int size = sb.Capacity;
                    if (QueryFullProcessImageName(hProc, 0, sb, ref size) && size > 0)
                    {
                        string path = sb.ToString(0, size);
                        resolved = NormalizeProcName(Path.GetFileName(path));
                    }
                }
                catch { }
                finally
                {
                    CloseHandle(hProc);
                }
            }
            cache[pid] = resolved;
            return resolved;
        }

        private static string GetWindowClassName(IntPtr hwnd)
        {
            var sb = new StringBuilder(128);
            int n = GetClassName(hwnd, sb, sb.Capacity);
            return n > 0 ? sb.ToString(0, n) : "";
        }

        private static bool IsIgnoredShellClass(string cls)
        {
            if (string.IsNullOrEmpty(cls)) return false;
            return cls == "Progman"
                || cls == "WorkerW"
                || cls == "Shell_TrayWnd"
                || cls == "Shell_SecondaryTrayWnd"
                || cls == "EdgeUiInputTopWndClass"
                || cls == "DummyDWMListenerWindow"
                || cls == "ForegroundStaging"
                || cls == "MultitaskingViewFrame"
                || cls == "NotifyIconOverflowWindow"
                || cls == "TaskListThumbnailWnd"
                || cls == "Windows.UI.Core.CoreWindow";
        }

        private static bool IsWindowCloaked(IntPtr hwnd)
        {
            int cloaked = 0;
            try
            {
                int hr = DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, out cloaked, Marshal.SizeOf(typeof(int)));
                return hr == 0 && cloaked != 0;
            }
            catch
            {
                return false;
            }
        }

        private static bool GetEffectiveRect(IntPtr hwnd, out RECT rect)
        {
            rect = new RECT();
            try
            {
                int hr = DwmGetWindowAttributeRect(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, out rect, Marshal.SizeOf(typeof(RECT)));
                if (hr == 0 && (rect.Right > rect.Left) && (rect.Bottom > rect.Top))
                {
                    return true;
                }
            }
            catch { }
            return GetWindowRect(hwnd, out rect);
        }

        private static RECT ClipToMonitor(IntPtr hwnd, RECT winRect, out RECT monRect)
        {
            monRect = winRect;
            IntPtr hMon = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
            if (hMon != IntPtr.Zero)
            {
                var mi = new MONITORINFO();
                mi.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
                if (GetMonitorInfo(hMon, ref mi))
                {
                    monRect = mi.rcMonitor;
                    var clipped = new RECT();
                    clipped.Left = Math.Max(winRect.Left, mi.rcWork.Left);
                    clipped.Top = Math.Max(winRect.Top, mi.rcWork.Top);
                    clipped.Right = Math.Min(winRect.Right, mi.rcWork.Right);
                    clipped.Bottom = Math.Min(winRect.Bottom, mi.rcWork.Bottom);
                    return clipped;
                }
            }
            return winRect;
        }

        private static bool RectsIntersect(RECT a, RECT b)
        {
            return a.Left < b.Right && a.Right > b.Left && a.Top < b.Bottom && a.Bottom > b.Top;
        }

        private static bool RectCovers(RECT outer, RECT inner, int tolerance)
        {
            return outer.Left <= inner.Left + tolerance
                && outer.Top <= inner.Top + tolerance
                && outer.Right >= inner.Right - tolerance
                && outer.Bottom >= inner.Bottom - tolerance;
        }

        private static IntPtr GetWindowLongPtrCompat(IntPtr hWnd, int nIndex)
        {
            if (IntPtr.Size == 8) return GetWindowLongPtr64(hWnd, nIndex);
            return new IntPtr(GetWindowLong32(hWnd, nIndex));
        }

        private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

        [StructLayout(LayoutKind.Sequential)]
        private struct RECT
        {
            public int Left;
            public int Top;
            public int Right;
            public int Bottom;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct MONITORINFO
        {
            public int cbSize;
            public RECT rcMonitor;
            public RECT rcWork;
            public uint dwFlags;
        }

        [DllImport("user32.dll")]
        private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

        [DllImport("user32.dll")]
        private static extern bool IsWindowVisible(IntPtr hWnd);

        [DllImport("user32.dll")]
        private static extern bool IsIconic(IntPtr hWnd);

        [DllImport("user32.dll")]
        private static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

        [DllImport("user32.dll")]
        private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

        [DllImport("user32.dll")]
        private static extern IntPtr GetWindow(IntPtr hWnd, uint uCmd);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

        [DllImport("user32.dll", EntryPoint = "GetWindowLong")]
        private static extern int GetWindowLong32(IntPtr hWnd, int nIndex);

        [DllImport("user32.dll", EntryPoint = "GetWindowLongPtr")]
        private static extern IntPtr GetWindowLongPtr64(IntPtr hWnd, int nIndex);

        [DllImport("user32.dll")]
        private static extern bool GetLayeredWindowAttributes(IntPtr hwnd, out uint pcrKey, out byte pbAlpha, out uint pdwFlags);

        [DllImport("user32.dll")]
        private static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint dwFlags);

        [DllImport("user32.dll")]
        private static extern bool GetMonitorInfo(IntPtr hMonitor, ref MONITORINFO lpmi);

        [DllImport("user32.dll")]
        private static extern bool SystemParametersInfo(uint uiAction, uint uiParam, ref bool pvParam, uint fWinIni);

        [DllImport("user32.dll")]
        public static extern bool SetProcessDPIAware();

        [DllImport("user32.dll")]
        public static extern bool SetProcessDpiAwarenessContext(IntPtr value);

        [DllImport("dwmapi.dll")]
        private static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out int pvAttribute, int cbAttribute);

        [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")]
        private static extern int DwmGetWindowAttributeRect(IntPtr hwnd, int dwAttribute, out RECT pvAttribute, int cbAttribute);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr OpenProcess(uint processAccess, bool bInheritHandle, uint processId);

        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern bool QueryFullProcessImageName(IntPtr hProcess, int dwFlags, StringBuilder lpExeName, ref int lpdwSize);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool CloseHandle(IntPtr hObject);
    }
}
