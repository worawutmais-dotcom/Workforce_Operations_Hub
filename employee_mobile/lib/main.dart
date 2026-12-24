import 'dart:async';
// Account-tab actions guard context use via a context.mounted check inside _snack.
// ignore_for_file: use_build_context_synchronously
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:geolocator/geolocator.dart';
import 'package:latlong2/latlong.dart';

import 'attendance_view_state.dart';
import 'bvn_api.dart';
import 'employee_login_validation.dart';
import 'identity_validation.dart';
import 'pwa_runtime.dart';
import 'pwa_release.dart';
import 'pwa_support.dart';
import 'theme.dart';

// Brand language shared with Admin Codex: a light-first enterprise green
// identity. Brand green is the single accent; amber = attention/late, red =
// checked-out/danger. Tokens live in theme.dart — these aliases keep the
// in-screen references short and on one system.
const _ink = kInk;
const _greenDeep = kBrandDeep;
const _orange = kAmber;

/// Embedded PPP mark: it is always available in a fresh PWA install. When the
/// owner uploads a brand image in Admin, [logoUrl] replaces this fallback.
class PppBrandMark extends StatelessWidget {
  const PppBrandMark({
    super.key,
    this.size = 48,
    this.logoUrl = '',
    this.onDark = false,
  });
  final double size;
  final String logoUrl;
  final bool onDark;

  @override
  Widget build(BuildContext context) {
    if (logoUrl.trim().startsWith('http')) {
      return ClipOval(
        child: Image.network(
          logoUrl,
          width: size,
          height: size,
          fit: BoxFit.contain,
          errorBuilder: (context, error, stackTrace) => _fallback(),
        ),
      );
    }
    return _fallback();
  }

  Widget _fallback() => ClipOval(
    child: Image.asset('assets/ppp.png', width: size, height: size),
  );
}

/// Lightweight Safari instruction card. It never blocks the login form; users
/// can dismiss it and continue directly to attendance.
class PwaInstallGuide extends StatelessWidget {
  const PwaInstallGuide({super.key, required this.onDismiss});

  final VoidCallback onDismiss;

  @override
  Widget build(BuildContext context) => SoftCard(
    padding: const EdgeInsets.all(14),
    color: const Color(0xFFF8FAFC),
    child: Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Container(
          width: 36,
          height: 36,
          decoration: BoxDecoration(
            color: kBrandSoft,
            borderRadius: BorderRadius.circular(kRadiusSm),
          ),
          child: const Icon(
            Icons.add_to_home_screen_rounded,
            color: kBrandDeep,
            size: 20,
          ),
        ),
        const SizedBox(width: 10),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Text(
                'เพิ่มแอปไว้บนหน้าจอ iPhone',
                style: TextStyle(
                  color: kInk,
                  fontSize: 13.5,
                  fontWeight: FontWeight.w700,
                ),
              ),
              const SizedBox(height: 3),
              const Text(
                'กดปุ่มแชร์ใน Safari แล้วเลือก “เพิ่มไปยังหน้าจอโฮม” (Add to Home Screen) เพื่อเปิดใช้งานเหมือนแอป',
                style: TextStyle(color: kMuted, fontSize: 12, height: 1.35),
              ),
              const SizedBox(height: 5),
              TextButton(
                onPressed: onDismiss,
                style: TextButton.styleFrom(
                  minimumSize: const Size(0, 32),
                  padding: const EdgeInsets.symmetric(horizontal: 6),
                ),
                child: const Text('ไว้ภายหลัง'),
              ),
            ],
          ),
        ),
      ],
    ),
  );
}

/// Google Sheets serialises a time-only cell as 1899-12-30T08:30:00...
/// Never surface that spreadsheet implementation detail in the employee app.
String _clockValue(Object? raw, {String fallback = '09:00'}) {
  final value = '${raw ?? ''}'.trim();
  final matched = RegExp(r'(?:T|\s|^)([01]?\d|2[0-3]):([0-5]\d)')
      .firstMatch(value);
  if (matched == null) return fallback;
  return '${matched.group(1)!.padLeft(2, '0')}:${matched.group(2)}';
}

// Attendance events are persisted as UTC instants. A substring of an ISO
// timestamp is UTC, not the employee's local clock (09:48 in Bangkok is
// 02:48Z). Keep the attendance-day boundary in Thailand time as well.
const _bangkokOffset = Duration(hours: 7);

DateTime? bangkokAttendanceDate(Object? raw) {
  final value = '${raw ?? ''}'.trim();
  if (value.isEmpty) return null;
  final parsed = DateTime.tryParse(value);
  if (parsed == null) return null;
  // Old time-only values have no zone. They describe the clock itself and
  // must not be shifted as if they were a UTC attendance event.
  if (!RegExp(r'(Z|[+-]\d{2}:\d{2})$').hasMatch(value)) return parsed;
  return parsed.toUtc().add(_bangkokOffset);
}

String bangkokAttendanceDay(Object? raw) {
  final date = bangkokAttendanceDate(raw);
  if (date == null) return '';
  return '${date.year.toString().padLeft(4, '0')}-${date.month.toString().padLeft(2, '0')}-${date.day.toString().padLeft(2, '0')}';
}

String? bangkokAttendanceClock(Object? raw) {
  final date = bangkokAttendanceDate(raw);
  if (date != null) {
    return '${date.hour.toString().padLeft(2, '0')}:${date.minute.toString().padLeft(2, '0')}';
  }
  final value = '${raw ?? ''}'.trim();
  final match = RegExp(r'(?:T|\s|^)([01]?\d|2[0-3]):([0-5]\d)')
      .firstMatch(value);
  if (match == null) return null;
  return '${match.group(1)!.padLeft(2, '0')}:${match.group(2)}';
}

/// Presentation-only account status. It deliberately derives from data that
/// is already in the employee session; it does not change identity or GPS
/// permissions.
class WorkIdentityStatus {
  const WorkIdentityStatus({
    required this.label,
    required this.detail,
    required this.locationPolicy,
    required this.requiresAction,
    required this.background,
    required this.foreground,
    required this.icon,
  });

  final String label;
  final String detail;
  final String locationPolicy;
  final bool requiresAction;
  final Color background;
  final Color foreground;
  final IconData icon;
}

WorkIdentityStatus workIdentityStatus({
  required bool profileNeedsUpdate,
  required bool identityPending,
  required bool locationRequired,
}) {
  final locationPolicy = locationRequired
      ? 'ลงเวลาตามพิกัดที่อนุญาต'
      : 'ไม่บังคับตรวจพิกัด';
  if (profileNeedsUpdate) {
    return const WorkIdentityStatus(
      label: 'ต้องอัปเดตข้อมูล',
      detail: 'เพิ่มเลขบัตรประชาชนและเบอร์โทรเพื่อให้ผู้ดูแลตรวจสอบ',
      locationPolicy: '',
      requiresAction: true,
      background: kAmberSoft,
      foreground: kAmberInk,
      icon: Icons.badge_outlined,
    ).withLocationPolicy(locationPolicy);
  }
  if (identityPending) {
    return const WorkIdentityStatus(
      label: 'กำลังตรวจสอบข้อมูล',
      detail: 'ส่งข้อมูลให้ผู้ดูแลตรวจสอบแล้ว',
      locationPolicy: '',
      requiresAction: false,
      background: Color(0xFFEAF2FF),
      foreground: Color(0xFF2459A6),
      icon: Icons.schedule_outlined,
    ).withLocationPolicy(locationPolicy);
  }
  return const WorkIdentityStatus(
    label: 'ข้อมูลยืนยันแล้ว',
    detail: 'ข้อมูลส่วนตัวได้รับการบันทึกแล้ว',
    locationPolicy: '',
    requiresAction: false,
    background: Color(0xFFE8F7EF),
    foreground: Color(0xFF08764E),
    icon: Icons.verified_outlined,
  ).withLocationPolicy(locationPolicy);
}

extension on WorkIdentityStatus {
  WorkIdentityStatus withLocationPolicy(String value) => WorkIdentityStatus(
    label: label,
    detail: detail,
    locationPolicy: value,
    requiresAction: requiresAction,
    background: background,
    foreground: foreground,
    icon: icon,
  );
}

// The whole app's visual language lives in theme.dart (see [bvnTheme]). Kept
// here as a thin alias so the MaterialApp call below stays readable.
ThemeData _theme(Brightness brightness) => bvnTheme(brightness);

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  // Error reporting (2026-12-21): uncaught errors go to the server error log.
  final previous = FlutterError.onError;
  FlutterError.onError = (details) {
    previous?.call(details);
    BvnApi().reportError(details.exceptionAsString(), details.stack?.toString() ?? '', 'flutter');
  };
  PlatformDispatcher.instance.onError = (error, stack) {
    BvnApi().reportError(error.toString(), stack.toString(), 'async');
    return true;
  };
  runApp(const BvnEmployeeApp());
}

class BvnEmployeeApp extends StatefulWidget {
  const BvnEmployeeApp({super.key});
  @override
  State<BvnEmployeeApp> createState() => _BvnEmployeeAppState();
}

class _BvnEmployeeAppState extends State<BvnEmployeeApp> {
  final _store = DeviceSessionStore();
  String? _id, _token;
  bool _restoring = true;
  static const _brandName = 'PPP';
  String _brandLogoUrl = '';
  @override
  void initState() {
    super.initState();
    _restore();
    _loadBranding();
  }

  Future<void> _loadBranding() async {
    if (!pwaNetworkOnline.value) return;
    try {
      final brand = await BvnApi().branding();
      if (mounted) {
        setState(() {
          _brandLogoUrl = brand['logoUrl']?.toString() ?? '';
        });
      }
    } catch (_) {
      // Brand refresh must never prevent attendance or login when offline.
    }
  }

  Future<void> _restore() async {
    final saved = await _store.load();
    if (saved != null) {
      // A cached PWA shell may open without a network. Do not erase a valid
      // device session just because its server-side validation cannot run.
      if (!pwaNetworkOnline.value) {
        if (mounted) {
          setState(() {
            _id = saved.id;
            _token = saved.token;
          });
        }
        if (mounted) setState(() => _restoring = false);
        return;
      }
      try {
        final id = await BvnApi().activate(saved.id, saved.token);
        if (mounted) {
          setState(() {
            _id = id;
            _token = saved.token;
          });
        }
      } catch (_) {
        await _store.clear();
      }
    }
    if (mounted) setState(() => _restoring = false);
  }

  Future<void> _login(String id, String token) async {
    await _store.save(id, token);
    if (mounted) {
      setState(() {
        _id = id;
        _token = token;
      });
    }
  }

  Future<void> _logout() async {
    await _store.clear();
    if (mounted) {
      setState(() {
        _id = null;
        _token = null;
      });
    }
  }

  @override
  Widget build(BuildContext context) => MaterialApp(
    debugShowCheckedModeBanner: false,
    title: 'PPP',
    theme: _theme(Brightness.light),
    darkTheme: _theme(Brightness.dark),
    // Operational screens must look the same in every staff device. A phone's
    // system dark setting must not change the contrast of attendance, GPS or
    // action states.
    themeMode: ThemeMode.light,
    builder: (context, child) => PwaOfflineBanner(
      online: pwaNetworkOnline,
      child: child ?? const SizedBox.shrink(),
    ),
    home: _restoring
        ? const Scaffold(body: Center(child: CircularProgressIndicator()))
        : _id == null
        ? LoginPage(
            onLogin: _login,
            brandName: _brandName,
            brandLogoUrl: _brandLogoUrl,
          )
        : EmployeeShell(
            employeeId: _id!,
            token: _token!,
            onLogout: _logout,
            brandName: _brandName,
            brandLogoUrl: _brandLogoUrl,
          ),
  );
}

/// Non-blocking PWA status. It makes stale/offline mode explicit while still
/// letting a cached employee screen remain visible.
class PwaOfflineBanner extends StatelessWidget {
  const PwaOfflineBanner({
    super.key,
    required this.online,
    required this.child,
  });

  final ValueListenable<bool> online;
  final Widget child;

  @override
  Widget build(BuildContext context) => ValueListenableBuilder<bool>(
    valueListenable: online,
    child: child,
    builder: (context, isOnline, child) => Stack(
      children: [
        child!,
        if (!isOnline)
          Positioned(
            top: 8,
            left: 12,
            right: 12,
            child: SafeArea(
              bottom: false,
              child: Material(
                color: Colors.transparent,
                child: Container(
                  padding: const EdgeInsets.fromLTRB(12, 8, 8, 8),
                  decoration: BoxDecoration(
                    color: const Color(0xFF7A4E00),
                    borderRadius: BorderRadius.circular(kRadiusSm),
                  ),
                  child: Row(
                    children: [
                      const Icon(
                        Icons.cloud_off_rounded,
                        color: Colors.white,
                        size: 18,
                      ),
                      const SizedBox(width: 8),
                      const Expanded(
                        child: Text(
                          'ไม่มีอินเทอร์เน็ต\nข้อมูลอาจยังไม่อัปเดต',
                          style: TextStyle(
                            color: Colors.white,
                            fontSize: 12.5,
                            fontWeight: FontWeight.w600,
                            height: 1.2,
                          ),
                        ),
                      ),
                      TextButton(
                        onPressed: refreshPwaNetworkState,
                        style: TextButton.styleFrom(
                          foregroundColor: Colors.white,
                          minimumSize: const Size(0, 32),
                          padding: const EdgeInsets.symmetric(horizontal: 8),
                        ),
                        child: const Text('ลองใหม่'),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
      ],
    ),
  );
}

class LoginPage extends StatefulWidget {
  const LoginPage({
    super.key,
    required this.onLogin,
    this.brandName = 'PPP',
    this.brandLogoUrl = '',
  });
  final Future<void> Function(String, String) onLogin;
  final String brandName, brandLogoUrl;
  @override
  State<LoginPage> createState() => _LoginPageState();
}

class _LoginPageState extends State<LoginPage> {
  final _employeeId = TextEditingController();
  final _password = TextEditingController();
  String? _error;
  bool _hidden = true, _submitting = false, _pwaGuideDismissed = false;

  bool get _showPwaGuide => shouldShowPwaInstallGuide(
    isIosWeb: isIosPwaBrowser,
    isStandalone: isPwaStandalone,
    isDismissed: _pwaGuideDismissed,
  );
  Future<void> _submit() async {
    final employeeId = _employeeId.text.trim().toUpperCase();
    final formError = employeeLoginError(
      employeeId: employeeId,
      password: _password.text,
    );
    if (formError != null) {
      setState(() => _error = formError);
      return;
    }
    setState(() {
      _submitting = true;
      _error = null;
    });
    try {
      final session = await BvnApi().login(employeeId, _password.text.trim());
      await widget.onLogin(session.employeeId, session.mobileToken);
    } on BvnApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } catch (_) {
      if (mounted) {
        setState(() => _error = 'เชื่อมต่อระบบไม่สำเร็จ ลองใหม่อีกครั้ง');
      }
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }

  @override
  void dispose() {
    _employeeId.dispose();
    _password.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    // Option 3 — minimal white login: centered BVN mark, clean fields, navy CTA.
    backgroundColor: Colors.white,
    body: SafeArea(
      child: Center(
        child: SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(24, 32, 24, 28),
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 420),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Center(
                  child: PppBrandMark(size: 68, logoUrl: widget.brandLogoUrl),
                ),
                const SizedBox(height: 18),
                Text(
                  widget.brandName,
                  textAlign: TextAlign.center,
                  style: const TextStyle(
                    color: _ink,
                    fontSize: 23,
                    letterSpacing: .2,
                    fontWeight: FontWeight.w700,
                  ),
                ),
                const SizedBox(height: 5),
                const Text(
                  'ระบบลงเวลาพนักงาน',
                  textAlign: TextAlign.center,
                  style: TextStyle(fontSize: 13, color: kMuted),
                ),
                if (_showPwaGuide) ...[
                  const SizedBox(height: 18),
                  PwaInstallGuide(
                    onDismiss: () => setState(() => _pwaGuideDismissed = true),
                  ),
                ],
                const SizedBox(height: 30),
                const Text(
                  'กรอกรหัสพนักงานและรหัสผ่านของคุณ',
                  textAlign: TextAlign.center,
                  style: TextStyle(fontSize: 13, color: kMuted),
                ),
                const SizedBox(height: 18),
                TextField(
                  controller: _employeeId,
                  enabled: !_submitting,
                  autofocus: true,
                  textCapitalization: TextCapitalization.characters,
                  decoration: const InputDecoration(
                    labelText: 'รหัสพนักงาน',
                    prefixIcon: Icon(Icons.badge_outlined),
                  ),
                  onSubmitted: (_) => _submit(),
                ),
                const SizedBox(height: 14),
                TextField(
                  controller: _password,
                  obscureText: _hidden,
                  keyboardType: TextInputType.text,
                  enabled: !_submitting,
                  decoration: InputDecoration(
                    labelText: 'รหัสผ่าน',
                    suffixIcon: IconButton(
                      icon: Icon(
                        _hidden
                            ? Icons.visibility_outlined
                            : Icons.visibility_off_outlined,
                      ),
                      onPressed: _submitting
                          ? null
                          : () => setState(() => _hidden = !_hidden),
                    ),
                  ),
                  onSubmitted: (_) => _submit(),
                ),
                if (_error != null)
                  Container(
                    margin: const EdgeInsets.only(top: 12),
                    padding: const EdgeInsets.symmetric(
                      horizontal: 12,
                      vertical: 10,
                    ),
                    decoration: BoxDecoration(
                      color: kDangerSoft,
                      borderRadius: BorderRadius.circular(kRadiusSm),
                    ),
                    child: Row(
                      children: [
                        const Icon(
                          Icons.error_outline_rounded,
                          size: 18,
                          color: kDanger,
                        ),
                        const SizedBox(width: 8),
                        Expanded(
                          child: Text(
                            _error!,
                            style: const TextStyle(
                              color: kDanger,
                              fontSize: 13,
                              fontWeight: FontWeight.w500,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                const SizedBox(height: 22),
                FilledButton(
                  onPressed: _submitting ? null : _submit,
                  child: Text(
                    _submitting ? 'กำลังเข้าสู่ระบบ…' : 'เข้าสู่ระบบ',
                  ),
                ),
                const SizedBox(height: 10),
                Center(
                  child: TextButton(
                    onPressed: _submitting
                        ? null
                        : () => _showLoginHelp(context),
                    child: const Text('ลืมรหัสผ่าน / ติดต่อผู้ดูแล'),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    ),
  );
}

void _showLoginHelp(BuildContext context) {
  showDialog<void>(
    context: context,
    builder: (ctx) => AlertDialog(
      title: const Text('เข้าระบบไม่ได้?'),
      content: const Text(
        'บัญชีพนักงานออกให้โดยผู้ดูแล/เจ้าของร้านเท่านั้น หากลืมรหัสผ่าน '
        'หรือรหัสพนักงาน หรือเข้าระบบไม่ได้ ให้ติดต่อผู้ดูแลร้านเพื่อขอรหัสผ่านใหม่ '
        'ผู้ดูแลจะออกรหัสใหม่ให้จากหน้าจัดการพนักงานได้ทันที',
        style: TextStyle(height: 1.5),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(ctx).pop(),
          child: const Text('เข้าใจแล้ว'),
        ),
      ],
    ),
  );
}

/// Formats an ISO "YYYY-MM-DD" date as a Thai Buddhist-era short date
/// (e.g. "5 ม.ค. 2569"). Returns the raw input unchanged if it is not an ISO
/// date, so partial/placeholder values still render. The stored value is never
/// changed — this is display only.
String thaiBuddhistDate(String iso) {
  final m = RegExp(r'^(\d{4})-(\d{2})-(\d{2})').firstMatch(iso);
  if (m == null) return iso.isEmpty ? '—' : iso;
  const months = [
    'ม.ค.',
    'ก.พ.',
    'มี.ค.',
    'เม.ย.',
    'พ.ค.',
    'มิ.ย.',
    'ก.ค.',
    'ส.ค.',
    'ก.ย.',
    'ต.ค.',
    'พ.ย.',
    'ธ.ค.',
  ];
  final year = int.parse(m.group(1)!);
  final month = int.parse(m.group(2)!);
  final day = int.parse(m.group(3)!);
  if (month < 1 || month > 12) return iso;
  return '$day ${months[month - 1]} ${year + 543}';
}

/// Distinct GPS failure causes so the employee gets a specific explanation and
/// the right one-tap fix instead of a transient, generic error toast.
enum _GpsIssue { serviceOff, denied, deniedForever, mocked, timeout }

class EmployeeShell extends StatefulWidget {
  const EmployeeShell({
    super.key,
    required this.employeeId,
    required this.token,
    required this.onLogout,
    required this.brandName,
    required this.brandLogoUrl,
  });
  final String employeeId, token, brandName, brandLogoUrl;
  final Future<void> Function() onLogout;
  @override
  State<EmployeeShell> createState() => _EmployeeShellState();
}

class _EmployeeShellState extends State<EmployeeShell>
    with WidgetsBindingObserver {
  bool _openedLeave = false;
  Map<String, dynamic>? _bonus;
  int _profileLoad = 0;
  int _tab = 0;
  String _name = '', _role = '', _status = 'กำลังตรวจสถานะวันนี้';
  String _shiftStart = '—', _shiftEnd = '—';
  String? _in, _out;
  bool _locationRequired = true, _busy = false;
  int _attendanceRevision = 0;
  bool _profileNeedsUpdate = false,
      _profilePending = false,
      _profilePromptShown = false;
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _refresh();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) _refresh(force: true);
  }

  Future<void> _refresh({bool force = false}) async {
    final revision = ++_profileLoad;
    try {
      // Profile and attendance history do not depend on one another. Load both
      // together so a Google Apps Script redirect is paid once in perceived time.
      final day = bangkokAttendanceDay(DateTime.now().toUtc());
      final api = BvnApi();
      if (force) api.clearEmployeeCache(widget.token);
      final results = await Future.wait([
        api.profile(widget.token),
        api.timeline(widget.token),
      ]);
      if (!mounted || revision != _profileLoad) return;
      final profile = results[0] as Map<String, dynamic>;
      bool validClock(String value) => RegExp(r'^\d{2}:\d{2}$').hasMatch(value);
      String clock(dynamic value) => _clockValue(value, fallback: '—');
      var shiftStart = clock(profile['shiftStart']);
      var shiftEnd = clock(profile['shiftEnd']);
      // The monthly endpoint is a compatible secondary source for work hours.
      // It avoids a blank home card if an older profile deployment omits the
      // schedule fields while the attendance/month API is already available.
      if (!validClock(shiftStart) || !validClock(shiftEnd)) {
        final now = _thaiNow();
        try {
          final month = await api.month(widget.token, now.year, now.month);
          shiftStart = validClock(shiftStart)
              ? shiftStart
              : clock(month['shiftStart'] ?? month['shift_start']);
          shiftEnd = validClock(shiftEnd)
              ? shiftEnd
              : clock(month['shiftEnd'] ?? month['shift_end']);
        } catch (_) {
          // Keep the truthful empty state. A missing schedule must never be
          // replaced with a made-up default on an employee's attendance view.
        }
      }
      final events = (results[1] as List<Map<String, dynamic>>)
          .where(
            (e) =>
                bangkokAttendanceDay(e['occurredAt']) == day &&
                e['status'] == 'accepted',
          )
          .toList();
      String? time(String type) {
        final event = events.where((e) => e['eventType'] == type).toList();
        return event.isEmpty
            ? null
            : bangkokAttendanceClock(event.first['occurredAt']);
      }

      if (mounted && revision == _profileLoad) {
        setState(() {
          _bonus = profile['bonus'] as Map<String, dynamic>?;
          _name = '${profile['name'] ?? ''}';
          _role = '${profile['role'] ?? ''}';
          _locationRequired = profile['locationRequired'] == true;
          _shiftStart = shiftStart;
          _shiftEnd = shiftEnd;
          _in = time('check_in');
          _out = time('check_out');
          _status = _out != null
              ? 'ลงเวลาออกงานแล้ว'
              : _in != null
              ? 'อยู่ระหว่างงาน'
              : 'ยังไม่ได้ลงเวลาเข้างาน';
        });
      }
      // Contact/identity information is optional at account creation. Ask the
      // employee once, after the operational home has loaded, instead of
      // blocking their first check-in.
      try {
        final identity = await api.identityProfile(widget.token);
        final profilePending = identity['pending'] == true;
        final needsUpdate =
            !profilePending &&
            (identity['identityComplete'] != true ||
                '${identity['phone'] ?? ''}'.trim().isEmpty);
        if (mounted && revision == _profileLoad) {
          setState(() {
            _profileNeedsUpdate = needsUpdate;
            _profilePending = profilePending;
          });
          if (needsUpdate && !_profilePromptShown) {
            _profilePromptShown = true;
            WidgetsBinding.instance.addPostFrameCallback(
              (_) => _offerProfileUpdate(),
            );
          }
        }
      } catch (_) {
        // A stale deployed backend may not have the optional profile action.
        // The app stays usable and the account page offers a manual retry.
      }
    } catch (_) {
      if (mounted && revision == _profileLoad) {
        setState(() => _status = 'ดึงสถานะจากระบบไม่สำเร็จ');
      }
    }
  }

  Future<void> _attendance(String type) async {
    if (_busy) return;
    setState(() => _busy = true);
    try {
      Position? p;
      // Both check-in and check-out must satisfy the allowed GPS area.
      if (shouldRequestCheckInLocation(
        locationRequired: _locationRequired,
        eventType: type,
      )) {
        if (!await Geolocator.isLocationServiceEnabled()) {
          if (mounted) await _showGpsHelp(_GpsIssue.serviceOff, type);
          return;
        }
        var permission = await Geolocator.checkPermission();
        if (permission == LocationPermission.denied) {
          permission = await Geolocator.requestPermission();
        }
        if (permission == LocationPermission.deniedForever) {
          if (mounted) await _showGpsHelp(_GpsIssue.deniedForever, type);
          return;
        }
        if (permission == LocationPermission.denied) {
          if (mounted) await _showGpsHelp(_GpsIssue.denied, type);
          return;
        }
        // Indoors a high-accuracy fix can take forever; give up after 20 s
        // with a clear message instead of an endless spinner.
        try {
          p = await Geolocator.getCurrentPosition(
            locationSettings: const LocationSettings(
              accuracy: LocationAccuracy.high,
              timeLimit: Duration(seconds: 20),
            ),
          );
        } on TimeoutException {
          if (mounted) await _showGpsHelp(_GpsIssue.timeout, type);
          return;
        }
      }
      final mocked = p?.isMocked ?? false;
      if (mocked) {
        if (mounted) await _showGpsHelp(_GpsIssue.mocked, type);
        return;
      }
      final res = await BvnApi().attendance(
        token: widget.token,
        eventType: type,
        latitude: p?.latitude ?? 0,
        longitude: p?.longitude ?? 0,
        accuracy: p?.accuracy ?? 0,
        mocked: mocked,
      );
      if (mounted) setState(() => _attendanceRevision++);
      await _refresh();
      if (mounted) {
        final ot =
            (res['data'] as Map<String, dynamic>?)?['overtime']
                as Map<String, dynamic>?;
        final otMin = (ot?['overtimeMinutes'] as num?)?.round() ?? 0;
        String msg = type == 'check_in'
            ? 'บันทึกเวลาเข้างานแล้ว'
            : 'บันทึกเวลาออกงานแล้ว';
        if (type == 'check_out' && otMin > 0) {
          final h = otMin ~/ 60, m = otMin % 60;
          final dur = h > 0
              ? '$h ชม. ${m > 0 ? '$m นาที' : ''}'.trim()
              : '$m นาที';
          msg = ot?['status'] == 'already_requested'
              ? 'บันทึกออกงานแล้ว • ทำเกินกะ ~$dur ระบบส่งให้ผู้ดูแลตรวจสอบแล้ว'
              : 'บันทึกออกงานแล้ว • ตรวจพบเวลาทำงานเกินกะ ~$dur ระบบส่งให้ผู้ดูแลตรวจสอบ';
        }
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(msg), duration: const Duration(seconds: 4)),
        );
      }
    } on BvnApiException catch (e) {
      // The server responded with a definite rejection (e.g. outside the
      // allowed area). Nothing was recorded, so this is a clear "cannot save".
      if (mounted) {
        ScaffoldMessenger.of(
          context,
        ).showSnackBar(SnackBar(content: Text('บันทึกไม่ได้ · ${e.message}')));
      }
    } catch (_) {
      // Likely a dropped connection / timeout: the server MAY already have
      // recorded the event. Re-check status before letting the employee resend
      // so a retry cannot create a duplicate check-in/out.
      await _refresh();
      final recorded = type == 'check_in' ? _in != null : _out != null;
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(
              recorded
                  ? 'บันทึกแล้ว · ระบบยืนยันเวลาให้เรียบร้อย ไม่ต้องกดซ้ำ'
                  : 'ยังไม่ยืนยันว่าบันทึก · ตรวจอินเทอร์เน็ตแล้วลองใหม่ได้ ระบบกันรายการซ้ำให้',
            ),
            duration: const Duration(seconds: 5),
          ),
        );
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _showGpsHelp(_GpsIssue issue, String type) async {
    final (String title, String body, String actionLabel) = switch (issue) {
      _GpsIssue.serviceOff => (
        'ยังเปิด GPS ไม่ได้',
        'เครื่องของคุณปิดบริการระบุตำแหน่ง (GPS) อยู่ เปิด GPS ในการตั้งค่า '
            'แล้วกลับมากดลงเวลาอีกครั้ง',
        'เปิดตั้งค่าตำแหน่ง',
      ),
      _GpsIssue.denied => (
        'ต้องอนุญาตให้เข้าถึงตำแหน่ง',
        'แอปใช้ตำแหน่งเพื่อยืนยันว่าคุณอยู่ในพื้นที่ที่อนุญาตให้ลงเวลาเท่านั้น '
            'กด "ลองใหม่" แล้วเลือกอนุญาตตำแหน่ง',
        'ลองใหม่',
      ),
      _GpsIssue.deniedForever => (
        'ตำแหน่งถูกปิดถาวร',
        'เครื่องนี้ปฏิเสธการเข้าถึงตำแหน่งแบบถาวร เปิดสิทธิ์ตำแหน่งให้แอปในหน้า '
            'ตั้งค่า แล้วกลับมาลงเวลาใหม่',
        'เปิดการตั้งค่าแอป',
      ),
      _GpsIssue.timeout => (
        'หาตำแหน่งไม่เจอ',
        'ใช้เวลาหาตำแหน่งนานเกิน 20 วินาที ลองออกไปใกล้หน้าต่างหรือที่โล่ง '
            'เปิด Wi-Fi ไว้ช่วยหาตำแหน่ง แล้วลองอีกครั้ง',
        'ลองอีกครั้ง',
      ),
      _GpsIssue.mocked => (
        'ตรวจพบการปลอมตำแหน่ง',
        'ระบบพบแอปจำลองตำแหน่งกำลังทำงาน ปิดแอปจำลองตำแหน่ง '
            'ก่อน แล้วลงเวลาอีกครั้ง',
        'เข้าใจแล้ว',
      ),
    };
    final act = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        icon: Icon(
          issue == _GpsIssue.mocked
              ? Icons.gpp_maybe_rounded
              : Icons.location_off_rounded,
          color: kDanger,
        ),
        title: Text(title, style: const TextStyle(fontSize: 17)),
        content: Text(body, style: const TextStyle(fontSize: 13, height: 1.4)),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: const Text('ปิด'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(context, true),
            child: Text(actionLabel),
          ),
        ],
      ),
    );
    if (act != true || !mounted) return;
    switch (issue) {
      case _GpsIssue.serviceOff:
        await Geolocator.openLocationSettings();
      case _GpsIssue.deniedForever:
        await Geolocator.openAppSettings();
      case _GpsIssue.denied:
      case _GpsIssue.timeout:
        // Retry after the current attempt has released its busy flag;
        // calling straight away would be ignored by the _busy guard.
        Future.delayed(Duration.zero, () { if (mounted) _attendance(type); });
      case _GpsIssue.mocked:
        break;
    }
  }

  @override
  Widget build(BuildContext context) {
    final pages = [
      _Today(
        bonus: _bonus,
        name: _name.isEmpty ? widget.employeeId : _name,
        role: _role,
        status: _status,
        checkIn: _in,
        checkOut: _out,
        shiftStart: _shiftStart,
        shiftEnd: _shiftEnd,
        busy: _busy,
        token: widget.token,
        onIn: () => _attendance('check_in'),
        onOut: () => _attendance('check_out'),
        onRefresh: () => _refresh(force: true),
      ),
      _MonthCalendar(
        token: widget.token,
        attendanceRevision: _attendanceRevision,
      ),
      _LeaveForm(
        token: widget.token,
        active: _tab == 2,
        onSent: () {
          if (_tab == 2) setState(() => _tab = 3);
        },
      ),
      RequestsPage(token: widget.token),
      AccountScreen(
        token: widget.token,
        name: _name,
        id: widget.employeeId,
        role: _role,
        locationRequired: _locationRequired,
        profileNeedsUpdate: _profileNeedsUpdate,
        identityPending: _profilePending,
        onLogout: widget.onLogout,
      ),
    ];
    return Scaffold(
      appBar: AppBar(
        title: Row(
          children: [
            PppBrandMark(size: 28, logoUrl: widget.brandLogoUrl, onDark: true),
            const SizedBox(width: 9),
            Expanded(
              child: Text(widget.brandName, overflow: TextOverflow.ellipsis),
            ),
          ],
        ),
      ),
      body: SafeArea(
        child: Stack(
          fit: StackFit.expand,
          children: [
            if (_openedLeave) Offstage(offstage: _tab != 2, child: pages[2]),
            if (_tab != 2) pages[_tab],
          ],
        ),
      ),
      bottomNavigationBar: NavigationBar(
        selectedIndex: _tab,
        onDestinationSelected: (value) {
          FocusScope.of(context).unfocus();
          // A message about the previous tab no longer applies here.
          ScaffoldMessenger.of(context).hideCurrentSnackBar();
          setState(() {
            _tab = value;
            if (value == 2) _openedLeave = true;
          });
          if (value == 0) _refresh(force: true);
        },
        destinations: const [
          NavigationDestination(
            icon: Icon(Icons.home_outlined),
            label: 'วันนี้',
          ),
          NavigationDestination(
            icon: Icon(Icons.access_time),
            label: 'เวลางาน',
          ),
          NavigationDestination(icon: Icon(Icons.event_note), label: 'ลางาน'),
          NavigationDestination(icon: Icon(Icons.list_alt), label: 'คำขอ'),
          NavigationDestination(
            icon: Icon(Icons.person_outline),
            label: 'บัญชี',
          ),
        ],
      ),
    );
  }

  Future<void> _offerProfileUpdate() async {
    if (!mounted) return;
    final open = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('อัปเดตโปรไฟล์'),
        content: const Text(
          'เพิ่มเลขบัตรประชาชนและเบอร์โทรเพื่อให้ฝ่ายดูแลยืนยันข้อมูลได้ คุณยังใช้งานเช็กอินต่อได้ตามปกติ',
          style: TextStyle(fontSize: 13),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: const Text('ไว้ภายหลัง'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(context, true),
            child: const Text('อัปเดตตอนนี้'),
          ),
        ],
      ),
    );
    if (open == true && mounted) setState(() => _tab = 4);
  }
}

/// Keeps the primary action above the persistent bottom navigation while using
/// otherwise-empty space on taller phones for the live GPS map.  A short
/// viewport keeps the proven compact height so the action remains reachable
/// without a cramped map or horizontal layout change.
DateTime _thaiNow() => DateTime.now().toUtc().add(const Duration(hours: 7));
double todayMapHeightForViewport(double viewportHeight) =>
    (viewportHeight - 600).clamp(280.0, 390.0).toDouble();

/// The permitted check-in/check-out zone is a positive rule, not an alert.
/// Keep it visibly green while allowing the underlying streets to remain
/// readable.  This is deliberately independent from whether the employee is
/// currently inside the zone.
const double kGeofenceAllowedAreaOpacity = .50;

/// 5000 -> "5,000", 1234.5 -> "1,234.50" (Thai money display).
String thaiBaht(num v) {
  final whole = v == v.roundToDouble();
  final parts = v.toStringAsFixed(whole ? 0 : 2).split('.');
  final i = parts[0].replaceAllMapped(RegExp(r'\B(?=(\d{3})+(?!\d))'), (_) => ',');
  return parts.length > 1 ? '$i.${parts[1]}' : i;
}

/// Bonus card on the home page (owner chose the metal card, 2026-12-24).
/// Colours follow the level: gold, silver, bronze, green, grey.
class BonusCard extends StatelessWidget {
  const BonusCard(this.bonus, {super.key});
  final Map<String, dynamic> bonus;

  static String note(Map<String, dynamic> bonus) {
    final level = (bonus['level'] as num?)?.toInt() ?? 0;
    return switch (bonus['status']) {
      'waiting' =>
        bonus['partial'] == true
            ? 'เริ่มนับเดือนเต็มเดือนแรก'
            : 'รอข้อมูลการลงเวลา',
      'late' => 'เดือนนี้มาสาย · เดือนหน้าเริ่มใหม่',
      'absent' => 'เดือนนี้ขาดงาน · เดือนหน้าเริ่มใหม่',
      _ when level >= 4 => 'ระดับสูงสุดแล้ว รักษาไว้นะ',
      _ when level > 0 =>
        'ครบเดือนหน้า ได้ LV${level + 1} ฿${200 + 100 * (level + 1)}',
      _ => 'ไม่สาย ไม่ขาดทั้งเดือน ได้ ฿300',
    };
  }

  @override
  Widget build(BuildContext context) {
    final level = (bonus['level'] as num?)?.toInt() ?? 0;
    final waiting = bonus['status'] == 'waiting';
    final (hi, mid, lo, edge, ink) = switch (level) {
      4 => (0xfffff0b0, 0xfff6bf34, 0xffd9980f, 0xff8a5200, 0xff432800),
      3 => (0xffffffff, 0xffc3cedb, 0xff97a6b8, 0xff5c6b7f, 0xff1f2e41),
      2 => (0xffffd9b5, 0xffe39a5c, 0xffcb7f42, 0xff6f3509, 0xff3a1900),
      1 => (0xff0f8a68, 0xff0a7a5b, 0xff04694e, 0xff03442f, 0xffffffff),
      _ => (0xffeef2f6, 0xffc3ccd6, 0xffa3afbc, 0xff64717f, 0xff25323f),
    };
    final color = Color(ink);
    final still = MediaQuery.disableAnimationsOf(context);
    return Container(
      // The darker strip below the card is its thickness.
      padding: const EdgeInsets.only(bottom: 3),
      decoration: BoxDecoration(
        color: Color(edge),
        borderRadius: BorderRadius.circular(14),
        boxShadow: const [
          BoxShadow(
            color: Color(0x331b3452),
            blurRadius: 12,
            offset: Offset(0, 5),
          ),
        ],
      ),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(14),
        child: DecoratedBox(
          decoration: BoxDecoration(
            gradient: LinearGradient(
              begin: const Alignment(-1, -.8),
              end: const Alignment(1, .8),
              colors: [Color(mid), Color(hi), Color(mid), Color(lo), Color(mid)],
              stops: const [0, .28, .5, .74, 1],
            ),
          ),
          child: Stack(
            children: [
              if (!still)
                Positioned.fill(
                  // One pass of light when the card appears, then it rests.
                  child: TweenAnimationBuilder<double>(
                    key: ValueKey(level),
                    tween: Tween(begin: -1.6, end: 1.6),
                    duration: const Duration(milliseconds: 1500),
                    curve: Curves.easeInOut,
                    builder: (_, x, _) => FractionalTranslation(
                      translation: Offset(x, 0),
                      child: const DecoratedBox(
                        decoration: BoxDecoration(
                          gradient: LinearGradient(
                            begin: Alignment(-.35, -.2),
                            end: Alignment(.35, .2),
                            colors: [
                              Color(0x00ffffff),
                              Color(0x80ffffff),
                              Color(0x00ffffff),
                            ],
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
              Padding(
                padding: const EdgeInsets.symmetric(
                  horizontal: 14,
                  vertical: 10,
                ),
                child: Row(
                  children: [
                    Text(
                      level > 0 ? 'LV$level' : 'LV–',
                      style: TextStyle(
                        color: color,
                        fontSize: 32,
                        height: 1.1,
                        fontWeight: FontWeight.w900,
                        letterSpacing: -.5,
                        shadows: const [
                          Shadow(color: Color(0x59ffffff), offset: Offset(0, 1)),
                        ],
                      ),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            'เบี้ยขยันเดือนนี้',
                            style: TextStyle(
                              color: color,
                              fontSize: 13,
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                          Text(
                            note(bonus),
                            style: TextStyle(
                              color: color,
                              fontSize: 12,
                              height: 1.35,
                              fontWeight: FontWeight.w500,
                            ),
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(width: 8),
                    Column(
                      mainAxisSize: MainAxisSize.min,
                      crossAxisAlignment: CrossAxisAlignment.end,
                      children: [
                        if (level > 0 && !waiting)
                          Text(
                            'ประมาณ',
                            style: TextStyle(
                              color: color,
                              fontSize: 11,
                              height: 1.1,
                              fontWeight: FontWeight.w500,
                            ),
                          ),
                        Text(
                          waiting ? '฿–' : '฿${bonus['amount'] ?? 0}',
                          style: TextStyle(
                            color: color,
                            fontSize: 22,
                            height: 1.2,
                            fontWeight: FontWeight.w800,
                            letterSpacing: -.3,
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _Today extends StatelessWidget {
  final Map<String, dynamic>? bonus;
  const _Today({
    this.bonus,
    required this.name,
    required this.role,
    required this.status,
    this.checkIn,
    this.checkOut,
    required this.shiftStart,
    required this.shiftEnd,
    required this.busy,
    required this.token,
    required this.onIn,
    required this.onOut,
    required this.onRefresh,
  });
  final String name, role, status, token, shiftStart, shiftEnd;
  final String? checkIn, checkOut;
  final bool busy;
  final Future<void> Function() onIn, onOut, onRefresh;

  String _initials() {
    final parts = name.trim().split(RegExp(r'\s+'));
    if (parts.isEmpty || parts.first.isEmpty) return '?';
    final a = parts.first[0];
    final b = parts.length > 1 ? parts[1][0] : '';
    return (a + b).toUpperCase();
  }

  String _hint() {
    final hasSchedule =
        RegExp(r'^\d{2}:\d{2}$').hasMatch(shiftStart) &&
        RegExp(r'^\d{2}:\d{2}$').hasMatch(shiftEnd);
    if (!hasSchedule) {
      return 'ยังซิงค์ตารางงานไม่สำเร็จ · แตะรีเฟรชเพื่อลองใหม่';
    }
    DateTime at(String hm) {
      final n = _thaiNow(), p = hm.split(':');
      return DateTime.utc(
        n.year,
        n.month,
        n.day,
        int.tryParse(p[0]) ?? 9,
        int.tryParse(p.length > 1 ? p[1] : '0') ?? 0,
      );
    }

    final now = _thaiNow();
    if (checkOut != null) return 'เช็กเอาต์แล้ว · บันทึกเวลาวันนี้ครบถ้วน';
    final startAt = at(shiftStart);
    var endAt = at(shiftEnd);
    // Overnight shift (e.g. 22:00–06:00): the end time falls on the next day.
    if (!endAt.isAfter(startAt)) endAt = endAt.add(const Duration(days: 1));
    if (checkIn != null) {
      final mins = endAt.difference(now).inMinutes;
      return mins > 0
          ? 'กำลังทำงาน · เลิกงาน $shiftEnd (อีก ${_dur(mins)})'
          : 'เลยเวลาเลิกงาน $shiftEnd แล้ว · กรุณาเช็กเอาต์';
    }
    final toStart = startAt.difference(now).inMinutes;
    if (toStart > 0) return 'เริ่มงาน $shiftStart · อีก ${_dur(toStart)}';
    // Shift has already started and not checked in. If it is also past the end
    // of the shift, the whole shift was missed — point the way forward instead
    // of telling the employee it is "time to start work".
    if (now.isAfter(endAt)) {
      return 'เลยเวลากะวันนี้ ($shiftStart–$shiftEnd) แล้ว · ยังไม่มีการเช็กอิน หากลืม ให้แจ้งผู้ดูแลเพื่อบันทึกย้อนหลัง';
    }
    final left = endAt.difference(now).inMinutes;
    return 'ถึงเวลาเข้างานแล้ว · กรุณาเช็กอิน (เหลือถึงเลิกงาน ${_dur(left)})';
  }

  String _dur(int mins) {
    if (mins >= 60) return '${mins ~/ 60} ชม. ${mins % 60} นาที';
    return '$mins นาที';
  }

  String _thaiDate() {
    const days = [
      'อาทิตย์',
      'จันทร์',
      'อังคาร',
      'พุธ',
      'พฤหัสบดี',
      'ศุกร์',
      'เสาร์',
    ];
    const months = [
      'ม.ค.',
      'ก.พ.',
      'มี.ค.',
      'เม.ย.',
      'พ.ค.',
      'มิ.ย.',
      'ก.ค.',
      'ส.ค.',
      'ก.ย.',
      'ต.ค.',
      'พ.ย.',
      'ธ.ค.',
    ];
    final now = _thaiNow();
    return '${days[now.weekday % 7]} ${now.day} ${months[now.month - 1]} ${now.year + 543}';
  }

  @override
  Widget build(BuildContext context) {
    final mapHeight = todayMapHeightForViewport(
      MediaQuery.sizeOf(context).height,
    );
    final clock = _thaiNow();
    final nowStr =
        '${clock.hour.toString().padLeft(2, '0')}:${clock.minute.toString().padLeft(2, '0')} น.';
    final color = Theme.of(context).colorScheme;
    final hasStarted = checkIn != null;
    final hasFinished = checkOut != null;
    final hasSchedule =
        RegExp(r'^\d{2}:\d{2}$').hasMatch(shiftStart) &&
        RegExp(r'^\d{2}:\d{2}$').hasMatch(shiftEnd);
    return Column(
      children: [
        Expanded(
          child: SingleChildScrollView(
            padding: const EdgeInsets.fromLTRB(16, 10, 16, 12),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Row(
                  children: [
                    CircleAvatar(
                      radius: 18,
                      backgroundColor: color.primaryContainer,
                      child: Text(
                        _initials(),
                        style: TextStyle(
                          color: color.onPrimaryContainer,
                          fontSize: 14,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            name,
                            style: const TextStyle(
                              fontSize: 15,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                          Text(
                            '${role.isEmpty ? 'พนักงาน' : role} · ${_thaiDate()}',
                            style: TextStyle(
                              fontSize: 11,
                              color: color.onSurfaceVariant,
                            ),
                          ),
                        ],
                      ),
                    ),
                    IconButton(
                      tooltip: 'รีเฟรชข้อมูล',
                      onPressed: onRefresh,
                      icon: const Icon(Icons.refresh_rounded, size: 20),
                    ),
                  ],
                ),
                const SizedBox(height: 10),
                if (bonus != null)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 10),
                    child: BonusCard(bonus!),
                  ),
                Container(
                  padding: const EdgeInsets.all(15),
                  decoration: BoxDecoration(
                    color: kBrandDeep,
                    borderRadius: BorderRadius.circular(kRadius),
                    border: Border.all(color: const Color(0xFF203B57)),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          Container(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 9,
                              vertical: 4,
                            ),
                            decoration: BoxDecoration(
                              color: Colors.white.withValues(alpha: .18),
                              borderRadius: BorderRadius.circular(999),
                            ),
                            child: Row(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                Container(
                                  width: 6,
                                  height: 6,
                                  decoration: const BoxDecoration(
                                    color: Colors.white,
                                    shape: BoxShape.circle,
                                  ),
                                ),
                                const SizedBox(width: 6),
                                Text(
                                  hasFinished
                                      ? 'เสร็จงานแล้ว'
                                      : hasStarted
                                      ? 'กำลังทำงาน'
                                      : 'รอเช็กอิน',
                                  style: const TextStyle(
                                    fontSize: 11,
                                    color: Colors.white,
                                    fontWeight: FontWeight.w700,
                                  ),
                                ),
                              ],
                            ),
                          ),
                          const Spacer(),
                          Text(
                            nowStr,
                            style: TextStyle(
                              fontSize: 12,
                              color: Colors.white.withValues(alpha: .78),
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 12),
                      Text(
                        hasSchedule ? 'กะงานวันนี้' : 'ตารางงานวันนี้',
                        style: TextStyle(
                          fontSize: 11.5,
                          color: Colors.white.withValues(alpha: .82),
                          fontWeight: FontWeight.w500,
                        ),
                      ),
                      const SizedBox(height: 4),
                      Text(
                        hasSchedule
                            ? '$shiftStart – $shiftEnd'
                            : 'ยังไม่มีข้อมูล',
                        style: const TextStyle(
                          fontSize: 24,
                          color: Colors.white,
                          fontWeight: FontWeight.w800,
                          letterSpacing: -.3,
                        ),
                      ),
                      const SizedBox(height: 7),
                      Text(
                        _hint(),
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          color: Colors.white.withValues(alpha: .9),
                          fontSize: 11.5,
                          height: 1.35,
                        ),
                      ),
                      if (!hasSchedule) ...[
                        const SizedBox(height: 8),
                        TextButton.icon(
                          onPressed: busy ? null : onRefresh,
                          icon: const Icon(Icons.sync_rounded, size: 16),
                          label: const Text('ลองซิงค์ตารางอีกครั้ง'),
                          style: TextButton.styleFrom(
                            foregroundColor: Colors.white,
                            padding: const EdgeInsets.symmetric(
                              horizontal: 8,
                              vertical: 4,
                            ),
                            textStyle: const TextStyle(
                              fontSize: 11,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                        ),
                      ],
                    ],
                  ),
                ),
                const SizedBox(height: 8),
                Row(
                  children: [
                    Expanded(
                      child: _timeTile(
                        context,
                        'เข้างาน',
                        checkIn ?? '—',
                        Icons.login_rounded,
                        hasStarted,
                      ),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: _timeTile(
                        context,
                        'ออกงาน',
                        checkOut ?? '—',
                        Icons.logout_rounded,
                        hasFinished,
                        accent: kDanger,
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 12),
                SizedBox(
                  height: mapHeight,
                  child: _CheckInMap(token: token),
                ),
              ],
            ),
          ),
        ),
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 6, 16, 8),
          child: SizedBox(
            width: double.infinity,
            height: 52,
            child: hasFinished
                ? OutlinedButton.icon(
                    onPressed: null,
                    icon: const Icon(Icons.check_circle_rounded, size: 19),
                    label: const Text('ลงเวลาครบแล้ววันนี้'),
                  )
                : !hasStarted
                ? FilledButton.icon(
                    onPressed: busy ? null : onIn,
                    style: FilledButton.styleFrom(backgroundColor: _greenDeep),
                    icon: busy
                        ? const SizedBox(
                            width: 17,
                            height: 17,
                            child: CircularProgressIndicator(
                              strokeWidth: 2.2,
                              color: Colors.white,
                            ),
                          )
                        : const Icon(Icons.login_rounded, size: 19),
                    label: Text(busy ? 'กำลังส่ง…' : 'เช็กอินเข้างาน'),
                  )
                : FilledButton.icon(
                    onPressed: busy ? null : onOut,
                    style: FilledButton.styleFrom(backgroundColor: _greenDeep),
                    icon: busy
                        ? const SizedBox(
                            width: 17,
                            height: 17,
                            child: CircularProgressIndicator(
                              strokeWidth: 2.2,
                              color: Colors.white,
                            ),
                          )
                        : const Icon(Icons.logout_rounded, size: 19),
                    label: Text(busy ? 'กำลังส่ง…' : 'เช็กเอาต์ออกงาน'),
                  ),
          ),
        ),
      ],
    );
  }

  Widget _timeTile(
    BuildContext context,
    String label,
    String value,
    IconData icon,
    bool completed, {
    Color accent = kBrand,
  }) {
    final tint = completed ? accent : kMuted;
    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(kRadiusSm),
        border: Border.all(
          color: completed ? accent.withValues(alpha: .35) : kHair,
        ),
        boxShadow: kSoftShadow,
      ),
      child: Row(
        children: [
          Container(
            width: 34,
            height: 34,
            decoration: BoxDecoration(
              color: completed
                  ? accent.withValues(alpha: .12)
                  : const Color(0xFFF0F3F0),
              borderRadius: BorderRadius.circular(9),
            ),
            child: Icon(icon, size: 18, color: tint),
          ),
          const SizedBox(width: 10),
          Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                label,
                style: const TextStyle(
                  fontSize: 11,
                  color: kMuted,
                  fontWeight: FontWeight.w500,
                ),
              ),
              const SizedBox(height: 1),
              Text(
                value,
                style: TextStyle(
                  fontSize: 18,
                  fontWeight: FontWeight.w800,
                  letterSpacing: -.3,
                  color: completed ? kInk : kMuted,
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

// Live check-in map: shows allowed sites (circles) + the employee's position,
// and whether they are inside any site's radius yet.
class _CheckInMap extends StatefulWidget {
  const _CheckInMap({required this.token});
  final String token;
  @override
  State<_CheckInMap> createState() => _CheckInMapState();
}

class _CheckInMapState extends State<_CheckInMap> {
  final _map = MapController();
  List<Map<String, dynamic>> _sites = [];
  LatLng? _me;
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<Position?> _position() async {
    try {
      if (await Geolocator.isLocationServiceEnabled()) {
        var perm = await Geolocator.checkPermission();
        if (perm == LocationPermission.denied) {
          perm = await Geolocator.requestPermission();
        }
        if (perm != LocationPermission.denied &&
            perm != LocationPermission.deniedForever) {
          final p = await Geolocator.getCurrentPosition(
            locationSettings: const LocationSettings(
              accuracy: LocationAccuracy.high,
            ),
          );
          return p;
        }
      }
    } catch (_) {}
    return null;
  }

  Future<void> _load() async {
    Future<List<Map<String, dynamic>>> loadSitesSafely() async {
      try {
        return await BvnApi().sites(widget.token);
      } catch (_) {
        return <Map<String, dynamic>>[];
      }
    }

    // Start the two slow operations together. The map can use cached sites
    // while a mobile browser obtains a fresh GPS reading; neither should wait
    // for the other on a normal check-in.
    final positionFuture = _position();
    // Handle an early sites failure inside its own future. With a persistent
    // map, the request can fail before the browser resolves GPS permission.
    final sitesFuture = loadSitesSafely();
    final p = await positionFuture;
    final sites = await sitesFuture;
    try {
      final me = p == null ? null : LatLng(p.latitude, p.longitude);
      if (mounted) {
        setState(() {
          _sites = sites;
          _me = me;
          _loading = false;
        });
        // Keep the camera about the current employee and the relevant site.
        // Including every company site made the radius too small to inspect.
        Map<String, dynamic>? nearest = sites.isEmpty ? null : sites.first;
        if (me != null) {
          const distance = Distance();
          for (final site in sites) {
            if (nearest == null ||
                distance(
                      me,
                      LatLng(
                        (site['lat'] as num).toDouble(),
                        (site['lng'] as num).toDouble(),
                      ),
                    ) <
                    distance(
                      me,
                      LatLng(
                        (nearest['lat'] as num).toDouble(),
                        (nearest['lng'] as num).toDouble(),
                      ),
                    )) {
              nearest = site;
            }
          }
        }
        final ownPoint = me == null ? null : <LatLng>[me];
        final mapPoints = <LatLng>[
          ...?ownPoint,
          if (nearest != null)
            LatLng(
              (nearest['lat'] as num).toDouble(),
              (nearest['lng'] as num).toDouble(),
            ),
        ];
        _fitPoints = mapPoints;
        WidgetsBinding.instance.addPostFrameCallback((_) => _fitView());
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _loading = false;
        });
      }
    }
  }

  // Points the camera frames on open, refresh and recentre: the employee
  // and the nearest check-in point, so both are always in view.
  List<LatLng> _fitPoints = const [];

  void _fitView() {
    if (!mounted || _fitPoints.isEmpty) return;
    if (_fitPoints.length == 1) {
      _map.move(_fitPoints.first, 16);
    } else {
      _map.fitCamera(
        CameraFit.bounds(
          bounds: LatLngBounds.fromPoints(_fitPoints),
          padding: const EdgeInsets.all(68),
          maxZoom: 16,
        ),
      );
    }
  }

  // Distance from the employee to the nearest check-in point, in km.
  String _distanceLabel(Map<String, dynamic>? site, double? metres) {
    if (site == null) return 'ยังไม่มีจุดลงเวลา';
    if (metres == null) return 'กำลังหาตำแหน่ง…';
    final radius = (site['radius'] as num?)?.toDouble() ?? 0;
    final km = metres / 1000;
    final kmText = km >= 10 ? km.toStringAsFixed(1) : km.toStringAsFixed(2);
    if (metres <= radius) return 'อยู่ในพื้นที่ · ห่าง $kmText กม.';
    return 'ห่างจุดลงเวลา $kmText กม.';
  }

  @override
  Widget build(BuildContext context) {
    Map<String, dynamic>? focus;
    double? focusDistance;
    if (_sites.isNotEmpty) {
      focus = _sites.first;
      if (_me != null) {
        const distance = Distance();
        for (final site in _sites) {
          final metres = distance(
            _me!,
            LatLng(
              (site['lat'] as num).toDouble(),
              (site['lng'] as num).toDouble(),
            ),
          );
          if (focusDistance == null || metres < focusDistance) {
            focus = site;
            focusDistance = metres;
          }
        }
      }
    }
    final center =
        _me ??
        (focus == null
            ? const LatLng(13.7563, 100.5018)
            : LatLng(
                (focus['lat'] as num).toDouble(),
                (focus['lng'] as num).toDouble(),
              ));
    const allowedAreaGreen = Color(0xFF16A34A);
    return ClipRRect(
      borderRadius: BorderRadius.circular(kRadius),
      child: Stack(
        children: [
          Positioned.fill(
            child: FlutterMap(
              mapController: _map,
              options: MapOptions(
                initialCenter: center,
                initialZoom: 16,
                interactionOptions: const InteractionOptions(
                  // Employees can pan and zoom to see the route to the site;
                  // the recentre button brings the map back. Rotation stays
                  // off so north is always up.
                  flags: InteractiveFlag.all & ~InteractiveFlag.rotate,
                ),
              ),
              children: [
                TileLayer(
                  urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
                  userAgentPackageName: 'com.bvnpackage.employee_mobile',
                  tileBuilder: null,
                ),
                // The area is a positive allowed zone for both actions.
                // Green at 50% opacity makes the business rule obvious
                // while preserving a usable street map beneath it.
                if (focus != null && _me != null)
                  PolylineLayer(
                    polylines: [
                      Polyline(
                        points: [
                          _me!,
                          LatLng(
                            (focus['lat'] as num).toDouble(),
                            (focus['lng'] as num).toDouble(),
                          ),
                        ],
                        strokeWidth: 3,
                        color: _ink.withValues(alpha: .55),
                        pattern: StrokePattern.dashed(segments: const [8, 6]),
                      ),
                    ],
                  ),
                if (focus != null)
                  CircleLayer(
                    circles: [
                      CircleMarker(
                        point: LatLng(
                          (focus['lat'] as num).toDouble(),
                          (focus['lng'] as num).toDouble(),
                        ),
                        radius: (focus['radius'] as num).toDouble(),
                        useRadiusInMeter: true,
                        color: allowedAreaGreen.withValues(
                          alpha: kGeofenceAllowedAreaOpacity,
                        ),
                        borderColor: allowedAreaGreen,
                        borderStrokeWidth: 2,
                      ),
                    ],
                  ),
                MarkerLayer(
                  markers: [
                    if (focus != null)
                      Marker(
                        point: LatLng(
                          (focus['lat'] as num).toDouble(),
                          (focus['lng'] as num).toDouble(),
                        ),
                        width: 30,
                        height: 30,
                        child: Container(
                          decoration: BoxDecoration(
                            color: _ink,
                            shape: BoxShape.circle,
                            border: Border.all(color: Colors.white, width: 2),
                          ),
                          child: const Icon(
                            Icons.business_rounded,
                            size: 16,
                            color: Colors.white,
                          ),
                        ),
                      ),
                    if (_me != null)
                      Marker(
                        point: _me!,
                        width: 18,
                        height: 18,
                        child: Container(
                          decoration: BoxDecoration(
                            color: _orange,
                            shape: BoxShape.circle,
                            border: Border.all(color: Colors.white, width: 2),
                          ),
                        ),
                      ),
                  ],
                ),
              ],
            ),
          ),
          Positioned(
            top: 12,
            left: 12,
            child: _MapGlassControl(
              icon: focusDistance == null
                  ? Icons.map_outlined
                  : Icons.straighten_rounded,
              label: _distanceLabel(focus, focusDistance),
            ),
          ),
          Positioned(
            top: 10,
            right: 10,
            child: _MapGlassControl(
              icon: _loading
                  ? Icons.location_searching_rounded
                  : Icons.refresh_rounded,
              tooltip: 'รีเฟรชตำแหน่ง',
              onTap: _loading ? null : _load,
            ),
          ),
          Positioned(
            top: 58,
            right: 10,
            child: _MapGlassControl(
              icon: Icons.my_location_rounded,
              tooltip: 'จัดให้เห็นทั้งที่ทำงานและตำแหน่งของฉัน',
              onTap: _fitView,
            ),
          ),
        ],
      ),
    );
  }
}

class _MapGlassControl extends StatelessWidget {
  const _MapGlassControl({
    required this.icon,
    this.label,
    this.tooltip,
    this.onTap,
  });

  final IconData icon;
  final String? label, tooltip;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final child = Container(
      height: 40,
      padding: EdgeInsets.symmetric(horizontal: label == null ? 0 : 12),
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: .82),
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: Colors.white.withValues(alpha: .9)),
        boxShadow: const [BoxShadow(color: Color(0x220F172A), blurRadius: 10)],
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, size: 19, color: _ink),
          if (label != null) ...[
            const SizedBox(width: 7),
            Text(
              label!,
              style: const TextStyle(fontSize: 11, fontWeight: FontWeight.w700),
            ),
          ],
        ],
      ),
    );
    if (onTap == null) return child;
    return Tooltip(
      message: tooltip ?? '',
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(12),
        child: child,
      ),
    );
  }
}

// Month calendar of attendance: color-coded days + one row per day with times.
class _MonthCalendar extends StatefulWidget {
  const _MonthCalendar({required this.token, required this.attendanceRevision});
  final String token;
  final int attendanceRevision;
  @override
  State<_MonthCalendar> createState() => _MonthCalendarState();
}

class _StatusStyle {
  const _StatusStyle(
    this.bg,
    this.fg,
    this.label, [
    this.accent = const Color(0x00000000),
  ]);
  final Color bg, fg, accent;
  final String label;
}

const _thMonths = [
  'มกราคม',
  'กุมภาพันธ์',
  'มีนาคม',
  'เมษายน',
  'พฤษภาคม',
  'มิถุนายน',
  'กรกฎาคม',
  'สิงหาคม',
  'กันยายน',
  'ตุลาคม',
  'พฤศจิกายน',
  'ธันวาคม',
];

const _thDows = [
  'อาทิตย์',
  'จันทร์',
  'อังคาร',
  'พุธ',
  'พฤหัสบดี',
  'ศุกร์',
  'เสาร์',
];

_StatusStyle _statusStyle(String s) {
  switch (s) {
    case 'normal':
      return const _StatusStyle(
        Color(0xFFD1FAE5),
        Color(0xFF047857),
        'ปกติ',
        Color(0xFF10B981),
      );
    case 'late':
      return const _StatusStyle(
        Color(0xFFFBE7BE),
        Color(0xFF8A5A05),
        'มาสาย',
        Color(0xFFE59313),
      );
    case 'incomplete':
      return const _StatusStyle(
        Color(0xFFFBD5D5),
        Color(0xFFB02727),
        'ไม่ครบ',
        Color(0xFFD83A3A),
      );
    case 'absent':
      return const _StatusStyle(
        Color(0xFFFBD5D5),
        Color(0xFFB02727),
        'ขาด',
        Color(0xFFD83A3A),
      );
    case 'leave':
      return const _StatusStyle(
        Color(0xFFD5E3FF),
        Color(0xFF1B4FD6),
        'ลา',
        Color(0xFF2F6BE0),
      );
    case 'holiday':
      return const _StatusStyle(
        Color(0xFFE7DFF6),
        Color(0xFF5B4C8A),
        'วันหยุด',
        Color(0xFF8A79C9),
      );
    case 'holiday_work':
      return const _StatusStyle(
        Color(0xFFD1FAE5),
        Color(0xFF047857),
        'เปิดทำงาน',
        Color(0xFF10B981),
      );
    default:
      return const _StatusStyle(Color(0x00000000), Color(0xFF9AA6B5), '');
  }
}

class _MonthCalendarState extends State<_MonthCalendar> {
  int _monthLoad = 0;
  late int _year, _month;
  List<Map<String, dynamic>> _days = [];
  bool _loading = true;
  String? _err;
  String? _selected;
  String _shiftStart = '';

  @override
  void initState() {
    super.initState();
    final now = _thaiNow();
    _year = now.year;
    _month = now.month;
    _load();
  }

  @override
  void didUpdateWidget(covariant _MonthCalendar oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (shouldReloadMonthForAttendanceRevision(
      previousRevision: oldWidget.attendanceRevision,
      currentRevision: widget.attendanceRevision,
    )) {
      _load();
    }
  }

  Future<void> _load() async {
    final revision = ++_monthLoad;
    setState(() {
      _loading = true;
      _err = null;
    });
    try {
      final data = await BvnApi().month(widget.token, _year, _month);
      final days = (data['days'] as List? ?? [])
          .whereType<Map<String, dynamic>>()
          .toList();
      final shiftStart = _clockValue(
        data['shiftStart'] ?? data['shift_start'],
        fallback: '',
      );
      final todayStr = bangkokAttendanceDay(DateTime.now().toUtc());
      final hasToday = days.any((d) => '${d['date']}' == todayStr);
      if (mounted && revision == _monthLoad) {
        setState(() {
          _days = days;
          _shiftStart = RegExp(r'^\d{1,2}:\d{2}$').hasMatch(shiftStart)
              ? shiftStart
              : '';
          // Keep the day the employee was looking at across a refresh.
          _selected = _selected != null && days.any((d) => '${d['date']}' == _selected)
              ? _selected
              : hasToday
              ? todayStr
              : (days.isNotEmpty ? '${days.last['date']}' : null);
          _loading = false;
        });
      }
    } catch (e) {
      if (mounted && revision == _monthLoad) {
        setState(() {
          _loading = false;
          _err = e.toString().replaceFirst('Exception: ', '');
        });
      }
    }
  }

  void _shift(int delta) {
    var m = _month + delta, y = _year;
    if (m < 1) {
      m = 12;
      y--;
    } else if (m > 12) {
      m = 1;
      y++;
    }
    setState(() {
      _month = m;
      _year = y;
      // A different month: the old grid would be wrong, so show the loader.
      _days = [];
    });
    _load();
  }

  @override
  Widget build(BuildContext context) {
    final worked = _days.where(isCompletedAttendance);
    final incomplete = _days.where((d) => d['status'] == 'incomplete').length;
    final absentCnt = _days.where((d) => d['status'] == 'absent').length;

    final otMin = _days.fold<int>(
      0,
      (s, d) => s + ((d['otMinutes'] as num?)?.round() ?? 0),
    );
    final lateCnt = _days.where((d) => d['late'] == true).length;
    final first = DateTime(_year, _month, 1).weekday % 7; // 0=Sun
    return RefreshIndicator(
      onRefresh: () {
        BvnApi().clearEmployeeCache(widget.token);
        return _load();
      },
      child: ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.fromLTRB(14, 6, 14, 14),
        children: [
          SizedBox(
            height: 38,
            child: Row(
              children: [
                IconButton(
                  visualDensity: VisualDensity.compact,
                  onPressed: () => _shift(-1),
                  icon: const Icon(Icons.chevron_left),
                ),
                Expanded(
                  child: Text(
                    '${_thMonths[_month - 1]} ${_year + 543}',
                    textAlign: TextAlign.center,
                    style: const TextStyle(
                      fontSize: 17,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ),
                if (_year != _thaiNow().year || _month != _thaiNow().month)
                  TextButton(
                    onPressed: () {
                      final now = _thaiNow();
                      _year = now.year;
                      _month = now.month;
                      _load();
                    },
                    child: const Text('เดือนนี้'),
                  ),
                IconButton(
                  visualDensity: VisualDensity.compact,
                  onPressed: () => _shift(1),
                  icon: const Icon(Icons.chevron_right),
                ),
              ],
            ),
          ),
          // First load: spinner. Refresh: a 2px bar in a fixed slot, so the
          // grid neither disappears nor jumps.
          if (_loading && _days.isEmpty)
            const Padding(
              padding: EdgeInsets.all(30),
              child: Center(child: CircularProgressIndicator()),
            ),
          SizedBox(
            height: 2,
            child: _loading && _days.isNotEmpty
                ? const LinearProgressIndicator(minHeight: 2)
                : null,
          ),
          if (_err != null)
            Padding(
              padding: const EdgeInsets.all(12),
              child: Text(
                'โหลดไม่ได้: $_err',
                style: const TextStyle(color: Color(0xFFC23636)),
              ),
            ),
          if (_days.isNotEmpty) ...[
            Row(
              children: [
                for (var i = 0; i < 7; i++)
                  Expanded(
                    child: Center(
                      child: Text(
                        ['อา', 'จ', 'อ', 'พ', 'พฤ', 'ศ', 'ส'][i],
                        style: TextStyle(
                          fontSize: 11,
                          fontWeight: FontWeight.w600,
                          color: i == 0
                              ? const Color(0xFFC0392B)
                              : i == 6
                              ? const Color(0xFF2F6BE0)
                              : const Color(0xFF8A94A3),
                        ),
                      ),
                    ),
                  ),
              ],
            ),
            const SizedBox(height: 4),
            GridView.count(
              crossAxisCount: 7,
              shrinkWrap: true,
              physics: const NeverScrollableScrollPhysics(),
              // Keep enough vertical room for the small OT multiplier marker.
              // A fixed taller cell prevents it from colliding with the date on
              // narrow installed-PWA viewports.
              mainAxisSpacing: 4,
              crossAxisSpacing: 4,
              childAspectRatio: .98,
              children: [
                for (var i = 0; i < first; i++) const SizedBox.shrink(),
                for (final d in _days) _dayCell(d),
              ],
            ),
            const SizedBox(height: 8),
            Wrap(
              spacing: 10,
              runSpacing: 5,
              children: [
                _legend(const Color(0xFFD1FAE5), 'ปกติ'),
                _legend(const Color(0xFFFBE7BE), 'สาย'),
                _legend(const Color(0xFFFBD5D5), 'ขาด/ไม่ครบ'),
                _legend(const Color(0xFFD5E3FF), 'ลา'),
                _legend(const Color(0xFFE7DFF6), 'วันหยุด'),
                _legend(const Color(0xFFDBEAFE), 'เปิด OT'),
                _legend(const Color(0xFFEDEFF2), 'เสาร์-อาทิตย์'),
              ],
            ),
            const SizedBox(height: 8),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 11),
              decoration: BoxDecoration(
                color: kBrandDeep,
                borderRadius: BorderRadius.circular(kRadius),
                boxShadow: kHeroShadow,
              ),
              child: Row(
                children: [
                  _stat('มาทำงาน', '${worked.length} วัน'),
                  _statDivider(),
                  _stat('มาสาย', '$lateCnt วัน'),
                  _statDivider(),
                  _stat('ขาด', '$absentCnt วัน'),
                  _statDivider(),
                  _stat('ไม่ครบ', '$incomplete วัน'),
                  _statDivider(),
                  _stat('OT รวม', '${(otMin / 60).toStringAsFixed(1)} ชม.'),
                ],
              ),
            ),
            if (_shiftStart.isNotEmpty) ...[
              const SizedBox(height: 8),
              _reminderBanner(),
            ],
            const SizedBox(height: 8),
            _selectedDetail(),
          ],
        ],
      ),
    );
  }

  Widget _stat(String label, String value) => Expanded(
    child: Column(
      children: [
        Text(
          value,
          style: const TextStyle(
            color: Colors.white,
            fontSize: 14,
            fontWeight: FontWeight.w800,
            letterSpacing: -.3,
          ),
        ),
        const SizedBox(height: 3),
        Text(
          label,
          style: TextStyle(
            color: Colors.white.withValues(alpha: .82),
            fontSize: 11.5,
            fontWeight: FontWeight.w500,
          ),
        ),
      ],
    ),
  );

  Widget _statDivider() => Container(
    width: 1,
    height: 34,
    color: Colors.white.withValues(alpha: .22),
  );

  Widget _legend(Color c, String t) => Row(
    mainAxisSize: MainAxisSize.min,
    children: [
      Container(
        width: 11,
        height: 11,
        decoration: BoxDecoration(
          color: c,
          borderRadius: BorderRadius.circular(3),
        ),
      ),
      const SizedBox(width: 5),
      Text(t, style: const TextStyle(fontSize: 11)),
    ],
  );

  Widget _dayCell(Map<String, dynamic> d) {
    final st = _statusStyle('${d['status']}');
    final date = '${d['date']}';
    final today = date == bangkokAttendanceDay(DateTime.now().toUtc());
    final selected = date == _selected;
    final hasIn = '${d['checkIn'] ?? ''}'.isNotEmpty;
    final hasOut = '${d['checkOut'] ?? ''}'.isNotEmpty;
    final hasStatus = st.label.isNotEmpty;
    final wd = DateTime.parse(date).weekday % 7; // 0=Sun..6=Sat
    final weekend = wd == 0 || wd == 6;
    final multiplier = _dayMultiplier(d);
    final adminOtOpen = d['adminOtOpen'] == true;
    // A premium policy alone must not look like a date the Admin opened for OT.
    // Keep the employee calendar aligned with the explicit Admin calendar setup.
    final showOtMultiplier = adminOtOpen && multiplier > 1;
    final bg = adminOtOpen && !hasIn && !hasOut
        ? const Color(0xFFDBEAFE)
        : hasStatus
        ? st.bg
        : (weekend ? const Color(0xFFEDEFF2) : Colors.transparent);
    final numColor = adminOtOpen && !hasIn && !hasOut
        ? const Color(0xFF154DB1)
        : hasStatus
        ? st.fg
        : (wd == 0
              ? const Color(0xFFC0392B)
              : wd == 6
              ? const Color(0xFF2F6BE0)
              : const Color(0xFF66707C));
    return GestureDetector(
      onTap: () => setState(() => _selected = date),
      child: Container(
        decoration: BoxDecoration(
          color: bg,
          borderRadius: BorderRadius.circular(9),
          border: selected
              ? Border.all(color: _greenDeep, width: 2)
              : today
              ? Border.all(color: _greenDeep, width: 1.2)
              : null,
        ),
        child: Stack(
          children: [
            Center(
              child: Column(
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  Text(
                    '${d['day']}',
                    style: TextStyle(
                      fontSize: 13,
                      color: numColor,
                      fontWeight: (selected || hasStatus)
                          ? FontWeight.w600
                          : FontWeight.normal,
                    ),
                  ),
                  const SizedBox(height: 3),
                  SizedBox(
                    height: 5,
                    child: (hasIn || hasOut)
                        ? Row(
                            mainAxisAlignment: MainAxisAlignment.center,
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              if (hasIn) _dot(_greenDeep),
                              if (hasIn && hasOut) const SizedBox(width: 3),
                              if (hasOut) _dot(const Color(0xFFC23636)),
                            ],
                          )
                        : hasStatus
                        ? Container(
                            width: 13,
                            height: 4,
                            decoration: BoxDecoration(
                              color: st.accent,
                              borderRadius: BorderRadius.circular(2),
                            ),
                          )
                        : const SizedBox.shrink(),
                  ),
                ],
              ),
            ),
            if (showOtMultiplier)
              Positioned(
                top: 3,
                right: 3,
                child: _otMultiplierBadge(multiplier, adminOpened: adminOtOpen),
              ),
          ],
        ),
      ),
    );
  }

  double _dayMultiplier(Map<String, dynamic> d) {
    final raw = d['multiplier'];
    return raw is num ? raw.toDouble() : double.tryParse('$raw') ?? 1;
  }

  String _multiplierText(double multiplier) =>
      multiplier == multiplier.roundToDouble()
      ? multiplier.toInt().toString()
      : multiplier.toStringAsFixed(1);

  Widget _otMultiplierBadge(double multiplier, {required bool adminOpened}) =>
      Semantics(
        label: adminOpened
            ? 'ร้านเปิด OT ตัวคูณ ×${_multiplierText(multiplier)}'
            : 'ตัวคูณ OT ×${_multiplierText(multiplier)}',
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 1.5),
          decoration: BoxDecoration(
            color: adminOpened ? _greenDeep : const Color(0xFF6C53B9),
            borderRadius: BorderRadius.circular(99),
            boxShadow: [
              BoxShadow(
                color: Colors.black.withValues(alpha: .12),
                blurRadius: 3,
                offset: const Offset(0, 1),
              ),
            ],
          ),
          child: Text(
            '×${_multiplierText(multiplier)}',
            style: const TextStyle(
              color: Colors.white,
              fontSize: 8.5,
              height: 1.1,
              fontWeight: FontWeight.w800,
            ),
          ),
        ),
      );

  Widget _dot(Color c) => Container(
    width: 5,
    height: 5,
    decoration: BoxDecoration(color: c, shape: BoxShape.circle),
  );

  Widget _reminderBanner() => Container(
    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
    decoration: BoxDecoration(
      color: const Color(0xFFE4F7EF),
      borderRadius: BorderRadius.circular(12),
      border: Border.all(color: const Color(0xFFBFE6D1)),
    ),
    child: Row(
      children: [
        const Icon(Icons.notifications_active, size: 18, color: _greenDeep),
        const SizedBox(width: 10),
        Expanded(
          child: Text(
            'เปิด "การเตือนลงเวลา" ในเมนูบัญชี เพื่อให้แอปเตือนก่อนถึงเวลาเข้างาน '
            '$_shiftStart น. และเตือนให้เช็กเอาต์หลังเลิกงาน',
            style: const TextStyle(fontSize: 12.5, color: Color(0xFF0A5B3B)),
          ),
        ),
      ],
    ),
  );

  Widget _selectedDetail() {
    final cs = Theme.of(context).colorScheme;
    Widget shell(Widget child) => Container(
      width: double.infinity,
      padding: const EdgeInsets.all(13),
      decoration: BoxDecoration(
        color: cs.surface,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: cs.outlineVariant),
      ),
      child: child,
    );
    if (_selected == null) {
      return shell(
        Text(
          'แตะวันในปฏิทินเพื่อดูรายละเอียดการลงเวลา',
          style: TextStyle(fontSize: 13, color: cs.onSurfaceVariant),
        ),
      );
    }
    final d = _days.firstWhere(
      (e) => '${e['date']}' == _selected,
      orElse: () => <String, dynamic>{},
    );
    if (d.isEmpty) {
      return shell(
        Text(
          'ไม่มีข้อมูลของวันที่เลือก',
          style: TextStyle(fontSize: 13, color: cs.onSurfaceVariant),
        ),
      );
    }
    final st = _statusStyle('${d['status']}');
    final dt = DateTime.parse('${d['date']}');
    final checkIn = '${d['checkIn'] ?? ''}';
    final checkOut = '${d['checkOut'] ?? ''}';
    final wm = (d['workedMinutes'] as num?)?.round() ?? 0;
    final ot = (d['otMinutes'] as num?)?.round() ?? 0;
    final holiday = '${d['holidayName'] ?? ''}';
    final holidayOpen = d['holidayOpen'] == true;
    final adminOtOpen = d['adminOtOpen'] == true;
    final multiplier = _dayMultiplier(d);
    final multiplierText = _multiplierText(multiplier);
    final leaveType = '${d['leaveType'] ?? ''}';
    final status = '${d['status']}';
    final title =
        'วัน${_thDows[dt.weekday % 7]} ${dt.day} ${_thMonths[dt.month - 1]}';
    final rows = <Widget>[];
    if (holiday.isNotEmpty) {
      rows.add(
        _detailLine(
          holidayOpen ? Icons.event_available : Icons.event_busy,
          holidayOpen ? 'เปิดทำงานวันหยุด' : 'วันหยุด',
          holidayOpen
              ? '$holiday · ร้านเปิด OT ×$multiplierText'
              : '$holiday · ยังไม่เปิด OT',
          holidayOpen ? _greenDeep : const Color(0xFF5F6B7E),
        ),
      );
    }
    // When an OT duration exists, its row carries the multiplier and Admin
    // state below. Avoid a second, redundant detail row that makes the phone
    // screen unnecessarily tall.
    if (ot == 0 && adminOtOpen && !holidayOpen) {
      rows.add(
        _detailLine(
          Icons.verified_rounded,
          'ร้านเปิด OT',
          'ทำงานวันนี้ได้ · ตัวคูณ OT ×$multiplierText',
          _greenDeep,
        ),
      );
    }
    if (status == 'leave') {
      rows.add(
        _detailLine(
          Icons.beach_access,
          'ลางาน',
          leaveType.isEmpty ? '—' : leaveType,
          const Color(0xFF1B4FD6),
        ),
      );
    }
    rows.add(
      _detailLine(
        Icons.login,
        'เข้างาน',
        checkIn.isEmpty ? '—' : checkIn,
        _greenDeep,
      ),
    );
    rows.add(
      _detailLine(
        Icons.logout,
        'ออกงาน',
        checkOut.isEmpty ? '—' : checkOut,
        const Color(0xFFC23636),
      ),
    );
    if (wm > 0) {
      rows.add(
        _detailLine(
          Icons.timelapse,
          'ชั่วโมงทำงาน',
          '${(wm / 60).toStringAsFixed(1)} ชม.',
          _ink,
        ),
      );
    }
    if (ot > 0) {
      final otLabel = adminOtOpen && multiplier > 1
          ? 'OT ×$multiplierText'
          : 'OT';
      final otValue =
          '${(ot / 60).toStringAsFixed(1)} ชม.'
          '${adminOtOpen && !holidayOpen ? ' · ร้านเปิด' : ''}';
      rows.add(_detailLine(Icons.more_time, otLabel, otValue, _orange));
    }
    if (status == 'future' || status == 'off') {
      rows.add(
        _detailLine(
          Icons.event_outlined,
          'สถานะ',
          status == 'future' ? ('${d['date']}' == bangkokAttendanceDay(DateTime.now().toUtc()) ? 'ยังไม่ได้ลงเวลาวันนี้' : 'ยังไม่ถึงวันทำงาน') : 'วันหยุดประจำสัปดาห์',
          kMuted,
        ),
      );
    } else if (status == 'incomplete') {
      rows.add(
        _detailLine(
          Icons.info_outline,
          'เวลาไม่ครบ',
          'ติดต่อผู้ดูแลเพื่อตรวจเวลา',
          kAmber,
        ),
      );
    } else if (checkIn.isEmpty && status != 'leave' && holiday.isEmpty) {
      rows.add(
        _detailLine(
          Icons.info_outline,
          'สถานะ',
          status == 'future' ? 'ยังไม่ได้ลงเวลา' : 'ไม่มีบันทึกการลงเวลา',
          status == 'future' ? const Color(0xFF64748B) : const Color(0xFFC23636),
        ),
      );
    }
    return shell(
      Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  title,
                  style: const TextStyle(
                    fontSize: 14,
                    fontWeight: FontWeight.w600,
                  ),
                ),
              ),
              if (st.label.isNotEmpty)
                Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 10,
                    vertical: 4,
                  ),
                  decoration: BoxDecoration(
                    color: st.bg,
                    borderRadius: BorderRadius.circular(999),
                  ),
                  child: Text(
                    st.label,
                    style: TextStyle(
                      fontSize: 12,
                      color: st.fg,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ),
            ],
          ),
          const SizedBox(height: 6),
          ...rows,
        ],
      ),
    );
  }

  Widget _detailLine(IconData icon, String label, String value, Color color) {
    final cs = Theme.of(context).colorScheme;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 3),
      child: Row(
        children: [
          Icon(icon, size: 16, color: color),
          const SizedBox(width: 8),
          Text(
            label,
            style: TextStyle(fontSize: 13, color: cs.onSurfaceVariant),
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              value,
              textAlign: TextAlign.end,
              style: TextStyle(
                fontSize: 14,
                fontWeight: FontWeight.w600,
                color: color,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

String repaymentHint(int amount, int count) {
  final cents = amount * 100;
  final base = cents ~/ count;
  final last = cents - base * (count - 1);
  String baht(int n) => thaiBaht(n / 100);
  if (count == 1) return 'หักครั้งเดียว ${baht(cents)} บาท';
  if (base == last) return 'งวดละ ${baht(base)} บาท × $count งวด';
  return '${count - 1} งวดแรก งวดละ ${baht(base)} บาท\nงวดสุดท้าย ${baht(last)} บาท';
}

class _AdvanceDialog extends StatefulWidget {
  const _AdvanceDialog(this.token, this.api);
  final BvnApi api;
  final String token;
  @override
  State<_AdvanceDialog> createState() => _AdvanceDialogState();
}

class _AdvanceDialogState extends State<_AdvanceDialog> {
  final form = GlobalKey<FormState>();
  int amount = 1000, installments = 1;
  String reason = '';
  bool sending = false;
  String? error;

  Future<void> submit() async {
    if (sending || !form.currentState!.validate()) return;
    setState(() {
      sending = true;
      error = null;
    });
    try {
      await widget.api.submitAdvance(
        token: widget.token,
        amount: amount.toDouble(),
        installments: installments,
        reason: reason,
      );
      if (mounted) Navigator.pop(context, true);
    } catch (e) {
      if (mounted) {
        setState(() {
          sending = false;
          error = 'ส่งคำขอไม่สำเร็จ กรุณาตรวจประวัติก่อนลองใหม่';
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) => PopScope(
    canPop: !sending,
    child: AlertDialog(
      scrollable: true,
      insetPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 20),
      title: const Text(
        'เบิกเงินล่วงหน้า',
        style: TextStyle(fontSize: 20, fontWeight: FontWeight.w600),
      ),
      content: Form(
        key: form,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Text(
              'เมื่อได้รับเงินแล้ว ระบบจะหักคืนจากเงินเดือนตามงวดที่จ่ายได้',
            ),
            const SizedBox(height: 18),
            DropdownButtonFormField<int>(
              initialValue: amount,
              decoration: const InputDecoration(labelText: 'จำนวนเงิน (บาท)'),
              items: [
                for (int i = 1; i <= 5; i++)
                  DropdownMenuItem(value: i * 1000, child: Text('$i,000 บาท')),
              ],
              onChanged: sending ? null : (n) => setState(() => amount = n!),
            ),
            const SizedBox(height: 18),
            DropdownButtonFormField<int>(
              initialValue: installments,
              decoration: const InputDecoration(labelText: 'หักจากเงินเดือน'),
              items: [
                for (int i = 1; i <= 10; i++)
                  DropdownMenuItem(value: i, child: Text('$i งวด')),
              ],
              onChanged: sending
                  ? null
                  : (n) => setState(() => installments = n!),
            ),
            const SizedBox(height: 10),
            Text(
              repaymentHint(amount, installments),
              style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600),
            ),
            const SizedBox(height: 18),
            TextFormField(
              enabled: !sending,
              maxLines: 2,
              maxLength: 500,
              decoration: const InputDecoration(labelText: 'เหตุผลการเบิก'),
              onChanged: (v) => reason = v.trim(),
              validator: (_) => reason.isEmpty ? 'กรุณาระบุเหตุผล' : null,
            ),
            if (error != null)
              Text(
                error!,
                style: TextStyle(color: Theme.of(context).colorScheme.error),
              ),
          ],
        ),
      ),
      actions: [
        TextButton(
          onPressed: sending ? null : () => Navigator.pop(context),
          child: const Text('ยกเลิก'),
        ),
        FilledButton(
          onPressed: sending ? null : submit,
          child: Text(sending ? 'กำลังส่ง…' : 'ส่งคำขอ'),
        ),
      ],
    ),
  );
}

class RequestsPage extends StatefulWidget {
  const RequestsPage({super.key, required this.token, this.api});
  final BvnApi? api;
  final String token;
  @override
  State<RequestsPage> createState() => _RequestsPageState();
}

class _RequestsPageState extends State<RequestsPage> {
  String _filter = 'all';
  int _loadId = 0;
  List<Map<String, dynamic>> _leaves = [];
  bool _loading = true;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final id = ++_loadId;
    final api = (widget.api ?? BvnApi())..clearEmployeeCache(widget.token);
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final data = await Future.wait([
        api.leaveCalendar(widget.token),
        api.timeRequests(widget.token),
        api.advances(widget.token),
      ]);
      final leaves = [
        ...data.first,
        ...data[2],
        ...data[1].where((r) => r['requestType'] == 'overtime'),
      ];
      String date(Map<String, dynamic> row) =>
          (row['requestDate'] ?? row['workDate'] ?? row['startDate'] ?? '')
              .toString();
      leaves.sort((x, y) => date(y).compareTo(date(x)));
      if (id != _loadId) return;
      if (mounted) {
        setState(() {
          _leaves = leaves;
          _loading = false;
        });
      }
    } catch (_) {
      if (id != _loadId) return;
      if (mounted) {
        setState(() {
          _loading = false;
          _error = 'ยังดึงคำขอจากระบบไม่ได้ ตรวจสอบอินเทอร์เน็ตแล้วลองใหม่';
        });
        // Rows already on screen stay; say the refresh failed instead.
        if (_leaves.isNotEmpty) {
          ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(content: Text(_error!)),
          );
        }
      }
    }
  }

  _StatusStyle _requestStyle(String status) {
    switch (status) {
      case 'paid':
        return const _StatusStyle(
          Color(0xFFE4F7EF),
          Color(0xFF0A7350),
          'จ่ายแล้ว',
        );
      case 'settled':
        return const _StatusStyle(
          Color(0xFFE5EEFF),
          Color(0xFF173E79),
          'หักคืนแล้ว',
        );
      case 'approved':
      case 'accepted':
        return const _StatusStyle(
          Color(0xFFE4F7EF),
          Color(0xFF0A7350),
          'อนุมัติ',
        );
      case 'rejected':
        return const _StatusStyle(
          Color(0xFFFDECEC),
          Color(0xFFC23636),
          'ไม่อนุมัติ',
        );
      default:
        return const _StatusStyle(
          Color(0xFFFFF1DD),
          Color(0xFFB45309),
          'รอตรวจ',
        );
    }
  }

  Widget _badge(String status) {
    final style = _requestStyle(status);
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 4),
      decoration: BoxDecoration(
        color: style.bg,
        borderRadius: BorderRadius.circular(99),
      ),
      child: Text(
        style.label,
        style: TextStyle(
          color: style.fg,
          fontSize: 11,
          fontWeight: FontWeight.w600,
        ),
      ),
    );
  }

  Widget _leaveCard(BuildContext context, Map<String, dynamic> item) => Card(
    child: Padding(
      padding: const EdgeInsets.all(14),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          _requestIcon(
            context,
            item['advanceId'] != null
                ? Icons.account_balance_wallet_outlined
                : item['requestType'] == 'overtime'
                ? Icons.more_time
                : Icons.event_busy_outlined,
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  item['advanceId'] != null
                      ? 'เบิกเงิน ฿${thaiBaht(item["amount"] as num)}'
                      : item['requestType'] == 'overtime'
                      ? 'OT · ${item['requestedMinutes']} นาที'
                      : '${item['leaveType'] ?? 'ลางาน'}',
                  style: const TextStyle(
                    fontSize: 15,
                    fontWeight: FontWeight.w600,
                  ),
                ),
                const SizedBox(height: 3),
                Text(
                  item['requestDate'] != null
                      ? thaiBuddhistDate(item['requestDate'].toString())
                      : item['workDate'] != null
                      ? thaiBuddhistDate(item['workDate'].toString())
                      : '${thaiBuddhistDate('${item['startDate'] ?? ''}')} ถึง ${thaiBuddhistDate('${item['endDate'] ?? ''}')}',
                  style: TextStyle(
                    fontSize: 12,
                    color: Theme.of(context).colorScheme.onSurfaceVariant,
                  ),
                ),
                if (item['advanceId'] != null &&
                    ['paid', 'settled'].contains(item['status']))
                  Text(
                    'หักแล้ว ${item["paidCount"] ?? 0}/${item["installments"] ?? 1} งวด · คงเหลือ ฿${thaiBaht((item["remaining"] ?? item["amount"]) as num)}',
                    style: const TextStyle(fontSize: 12),
                  ),
                if ('${item['reason'] ?? ''}'.trim().isNotEmpty) ...[
                  const SizedBox(height: 5),
                  Text(
                    '${item['reason']}',
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      fontSize: 12,
                      color: Theme.of(context).colorScheme.onSurfaceVariant,
                    ),
                  ),
                ],
                if ('${item['status'] ?? ''}' == 'rejected' &&
                    '${item['reviewerNote'] ?? ''}'.trim().isNotEmpty) ...[
                  const SizedBox(height: 7),
                  Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 10,
                      vertical: 7,
                    ),
                    decoration: BoxDecoration(
                      color: const Color(0xFFFDECEC),
                      borderRadius: BorderRadius.circular(8),
                    ),
                    child: Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Icon(
                          Icons.info_outline,
                          size: 15,
                          color: Color(0xFFC23636),
                        ),
                        const SizedBox(width: 6),
                        Expanded(
                          child: Text(
                            'เหตุผล: ${item['reviewerNote']}',
                            style: const TextStyle(
                              fontSize: 12,
                              height: 1.4,
                              color: Color(0xFFC23636),
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                ],
              ],
            ),
          ),
          const SizedBox(width: 8),
          _badge('${item['status'] ?? 'pending'}'),
        ],
      ),
    ),
  );

  Widget _requestIcon(BuildContext context, IconData icon) => Container(
    width: 38,
    height: 38,
    decoration: BoxDecoration(
      color: Theme.of(context).colorScheme.primaryContainer,
      borderRadius: BorderRadius.circular(12),
    ),
    child: Icon(
      icon,
      size: 20,
      color: Theme.of(context).colorScheme.onPrimaryContainer,
    ),
  );

  @override
  Widget build(BuildContext context) {
    final leaves = _leaves
        .where(
          (r) =>
              _filter == 'all' ||
              r['status'] == _filter ||
              (_filter == 'approved' &&
                  ['accepted', 'paid', 'settled'].contains(r['status'])),
        )
        .toList();
    return RefreshIndicator(
      onRefresh: _load,
      child: ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.fromLTRB(20, 16, 20, 28),
        children: [
          Row(
            children: [
              const Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      'คำขอของฉัน',
                      style: TextStyle(
                        fontSize: 22,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                    SizedBox(height: 3),
                    Text(
                      'ติดตามการลา OT และเงินเบิก',
                      style: TextStyle(fontSize: 12),
                    ),
                  ],
                ),
              ),
              IconButton(
                onPressed: _loading ? null : _load,
                icon: const Icon(Icons.refresh_rounded),
              ),
            ],
          ),
          const SizedBox(height: 12),
          if (BvnApi.advanceRule[widget.token]?['canRequest'] == false) ...[
            Container(
              width: double.infinity,
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
              decoration: BoxDecoration(
                color: const Color(0xFFFFF1EA),
                borderRadius: BorderRadius.circular(10),
              ),
              child: Text(
                BvnApi.advanceRule[widget.token]!['blockReason'].toString(),
                style: const TextStyle(fontSize: 13, color: Color(0xFF7C2D12)),
              ),
            ),
            const SizedBox(height: 8),
          ],
          FilledButton.icon(
            icon: const Icon(Icons.account_balance_wallet_outlined),
            label: Text(
              BvnApi.advanceRule[widget.token]?['outsource'] == true
                  ? 'ผู้รับเหมาเบิกเงินล่วงหน้าไม่ได้'
                  : BvnApi.advanceRule[widget.token]?['canRequest'] == false
                  ? 'เบิกใหม่ได้เมื่อเคลียร์ยอดเดิมแล้ว'
                  : 'เบิกเงินล่วงหน้า',
            ),
            onPressed: BvnApi.advanceRule[widget.token]?['canRequest'] == false
                ? null
                : () async {
              final sent = await showDialog<bool>(
                context: context,
                barrierDismissible: false,
                builder: (_) =>
                    _AdvanceDialog(widget.token, widget.api ?? BvnApi()),
              );
              if (!context.mounted || sent != true) return;
              ScaffoldMessenger.of(context).showSnackBar(
                const SnackBar(
                  content: Text('ส่งคำขอเบิกเงินแล้ว รอผู้ดูแลอนุมัติ'),
                ),
              );
              _filter = 'all';
              await _load();
            },
          ),
          const SizedBox(height: 10),
          Wrap(
            spacing: 6,
            children: [
              for (final e in const {
                'all': 'ทั้งหมด',
                'pending': 'รอผล',
                'approved': 'อนุมัติ',
                'rejected': 'ไม่อนุมัติ',
              }.entries)
                ChoiceChip(
                  showCheckmark: false,
                  label: Text(
                    e.value,
                    style: TextStyle(
                      color: _filter == e.key ? Colors.white : kInk,
                    ),
                  ),
                  selectedColor: kInk,
                  selected: _filter == e.key,
                  onSelected: (_) => setState(() => _filter = e.key),
                ),
            ],
          ),
          SizedBox(
            height: 2,
            child: _loading && _leaves.isNotEmpty
                ? const LinearProgressIndicator(minHeight: 2)
                : null,
          ),
          if (_loading && _leaves.isEmpty)
            const Padding(
              padding: EdgeInsets.all(30),
              child: Center(child: CircularProgressIndicator()),
            )
          else if (_error != null && _leaves.isEmpty)
            Card(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(_error!),
                    const SizedBox(height: 10),
                    OutlinedButton(
                      onPressed: _load,
                      child: const Text('ลองใหม่'),
                    ),
                  ],
                ),
              ),
            )
          else if (leaves.isEmpty)
            Card(
              child: Padding(
                padding: const EdgeInsets.all(20),
                child: Column(
                  children: [
                    Icon(
                      Icons.inbox_outlined,
                      size: 34,
                      color: Theme.of(context).colorScheme.onSurfaceVariant,
                    ),
                    const SizedBox(height: 8),
                    const Text(
                      'ยังไม่มีคำขอ',
                      style: TextStyle(fontWeight: FontWeight.w600),
                    ),
                    const SizedBox(height: 3),
                    const Text(
                      'การลา OT และเงินเบิกจะแสดงตามสถานะที่เลือก',
                      textAlign: TextAlign.center,
                    ),
                  ],
                ),
              ),
            )
          else ...[
            Text(
              'ประวัติคำขอ',
              style: TextStyle(
                fontSize: 13,
                fontWeight: FontWeight.w600,
                color: Theme.of(context).colorScheme.onSurfaceVariant,
              ),
            ),
            const SizedBox(height: 8),
            ...leaves.map(
              (e) => Padding(
                padding: const EdgeInsets.only(bottom: 9),
                child: _leaveCard(context, e),
              ),
            ),
          ],
        ],
      ),
    );
  }
}

class _LeaveForm extends StatefulWidget {
  const _LeaveForm({
    required this.active,
    required this.token,
    required this.onSent,
  });
  final bool active;
  final String token;
  final VoidCallback onSent;
  @override
  State<_LeaveForm> createState() => _LeaveFormState();
}

class _LeaveFormState extends State<_LeaveForm> {
  String _type = 'ลาป่วย';
  DateTime? _start, _end;
  bool _sending = false;
  final _reason = TextEditingController();
  int? _selectedWorkdays;
  bool _checkingWorkdays = false;

  @override
  void didUpdateWidget(covariant _LeaveForm oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.active && !oldWidget.active) {
      BvnApi().clearEmployeeCache(widget.token);
    }
  }

  @override
  void dispose() {
    _reason.dispose();
    super.dispose();
  }

  Future<void> _pick(bool start) async {
    final d = await showDatePicker(
      context: context,
      initialDate: start
          ? (_start ?? DateTime.now())
          : (_end ?? _start ?? DateTime.now()),
      firstDate: DateTime.now().subtract(const Duration(days: 1)),
      lastDate: DateTime.now().add(const Duration(days: 365)),
    );
    if (d == null || !mounted) return;
    setState(() {
      if (start) {
        _start = d;
      } else {
        _end = d;
      }
      _selectedWorkdays = null;
      _checkingWorkdays = _days > 0;
    });
    final from = _start, to = _end;
    if (!_checkingWorkdays || from == null || to == null) return;
    int? count;
    try {
      count = await BvnApi().leaveWorkdays(widget.token, from, to);
    } catch (_) {
      // Keep the form usable and avoid displaying an unverified count.
    }
    if (!mounted || from != _start || to != _end) return;
    setState(() {
      _selectedWorkdays = count;
      _checkingWorkdays = false;
    });
  }

  Future<void> _send() async {
    if (_sending || _checkingWorkdays || _selectedWorkdays == 0) return;
    if (_start == null ||
        _end == null ||
        _reason.text.trim().isEmpty ||
        _end!.isBefore(_start!)) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('เลือกวันลาให้ถูกต้องและระบุเหตุผล')),
      );
      return;
    }
    setState(() => _sending = true);
    try {
      await BvnApi().submitLeave(
        token: widget.token,
        leaveType: _type,
        start: _start!,
        end: _end!,
        reason: _reason.text.trim(),
      );
      // The month calendar and balance must show the new request right away.
      BvnApi().clearEmployeeCache(widget.token);
      if (mounted) {
        setState(() {
          _start = null;
          _end = null;
          _reason.clear();
        });
        _selectedWorkdays = null;
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text('ส่งคำขอลาแล้ว กำลังเปิดหน้าติดตามสถานะ'),
          ),
        );
        widget.onSent();
      }
    } on BvnApiException catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(e.message)));
      }
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  String _thDate(DateTime? d) => d == null
      ? 'เลือกวัน'
      : '${d.day} ${_thMonths[d.month - 1].substring(0, 3)} ${d.year + 543}';

  int get _days => (_start != null && _end != null && !_end!.isBefore(_start!))
      ? _end!.difference(_start!).inDays + 1
      : 0;

  Widget _dateTile(
    BuildContext context,
    String label,
    DateTime? value,
    bool start,
  ) => Expanded(
    child: InkWell(
      onTap: _sending ? null : () => _pick(start),
      borderRadius: BorderRadius.circular(12),
      child: Container(
        padding: const EdgeInsets.all(12),
        decoration: BoxDecoration(
          border: Border.all(
            color: Theme.of(context).colorScheme.outlineVariant,
          ),
          borderRadius: BorderRadius.circular(12),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              label,
              style: TextStyle(
                fontSize: 12,
                color: Theme.of(context).colorScheme.onSurfaceVariant,
              ),
            ),
            const SizedBox(height: 4),
            Row(
              children: [
                Icon(
                  Icons.event,
                  size: 18,
                  color: value == null
                      ? Theme.of(context).disabledColor
                      : _greenDeep,
                ),
                const SizedBox(width: 6),
                Text(
                  _thDate(value),
                  style: TextStyle(
                    fontSize: 15,
                    color: value == null
                        ? Theme.of(context).disabledColor
                        : Theme.of(context).colorScheme.onSurface,
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    ),
  );

  @override
  Widget build(BuildContext context) {
    const types = ['ลาป่วย', 'ลากิจ', 'ลาพักร้อน', 'ลาอื่น ๆ'];
    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 14, 16, 16),
      children: [
        const Text(
          'ขอลางาน',
          style: TextStyle(fontSize: 19, fontWeight: FontWeight.w600),
        ),
        if (_start != null && _end != null && !_end!.isBefore(_start!)) ...[
          const SizedBox(height: 10),
          Builder(
            builder: (context) {
              final days = _end!.difference(_start!).inDays + 1;
              return Text(
                'ช่วงวันที่เลือก $days วัน (รวมวันหยุด) · ระบบนับวันลาเฉพาะวันทำงาน',
                style: const TextStyle(
                  fontSize: 12,
                  color: kMuted,
                  height: 1.4,
                ),
              );
            },
          ),
        ],
        const SizedBox(height: 14),
        Text(
          'ประเภทการลา',
          style: TextStyle(
            fontSize: 13,
            color: Theme.of(context).colorScheme.onSurfaceVariant,
          ),
        ),
        const SizedBox(height: 8),
        Wrap(
          spacing: 8,
          runSpacing: 8,
          children: [
            for (final t in types)
              ChoiceChip(
                label: Text(t),
                selected: _type == t,
                onSelected: _sending ? null : (_) => setState(() => _type = t),
                selectedColor: _greenDeep,
                labelStyle: TextStyle(
                  color: _type == t
                      ? Colors.white
                      : Theme.of(context).colorScheme.onSurface,
                ),
                backgroundColor: Theme.of(context)
                    .colorScheme
                    .surfaceContainerHighest,
                showCheckmark: false,
              ),
          ],
        ),
        if (_type == 'ลาป่วย') ...[
          const SizedBox(height: 10),
          Container(
            padding: const EdgeInsets.all(10),
            decoration: BoxDecoration(
              color: const Color(0xFFF7F9FB),
              borderRadius: BorderRadius.circular(kRadiusSm),
              border: Border.all(color: kHair),
            ),
            child: const Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Icon(Icons.info_outline, size: 16, color: kMuted),
                SizedBox(width: 8),
                Expanded(
                  child: Text(
                    'ลาป่วยตามที่ป่วยจริง · ลาตั้งแต่ 3 วันทำงานขึ้นไป ต้องแสดงใบรับรองแพทย์',
                    style: TextStyle(fontSize: 12, color: kMuted, height: 1.4),
                  ),
                ),
              ],
            ),
          ),
        ],
        const SizedBox(height: 14),
        Row(
          children: [
            _dateTile(context, 'ตั้งแต่', _start, true),
            const SizedBox(width: 10),
            _dateTile(context, 'ถึง', _end, false),
          ],
        ),
        if (_days > 0)
          Padding(
            padding: const EdgeInsets.only(top: 10),
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
              decoration: BoxDecoration(
                color: const Color(0xFFEAF1FF),
                borderRadius: BorderRadius.circular(10),
              ),
              child: Row(
                children: [
                  const Icon(
                    Icons.info_outline,
                    size: 16,
                    color: Color(0xFF1B4FD6),
                  ),
                  const SizedBox(width: 6),
                  Flexible(
                    child: Text(
                      _checkingWorkdays
                          ? 'กำลังนับวันทำงาน…'
                          : _selectedWorkdays == null
                          ? 'ยังตรวจสอบจำนวนวันทำงานไม่ได้'
                          : _selectedWorkdays == 0
                          ? 'ช่วงนี้ไม่มีวันทำงาน'
                          : 'นับวันลา $_selectedWorkdays วันทำงาน',
                      style: const TextStyle(
                        color: Color(0xFF1B4FD6),
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
        const SizedBox(height: 14),
        TextField(
          controller: _reason,
          maxLines: 3,
          decoration: InputDecoration(
            labelText: 'เหตุผล',
            alignLabelWithHint: true,
            border: OutlineInputBorder(borderRadius: BorderRadius.circular(12)),
          ),
        ),
        const SizedBox(height: 16),
        SizedBox(
          height: 50,
          child: FilledButton.icon(
            onPressed: _sending || _checkingWorkdays || _selectedWorkdays == 0
                ? null
                : _send,
            icon: _sending
                ? const SizedBox(
                    width: 16,
                    height: 16,
                    child: CircularProgressIndicator(
                      strokeWidth: 2,
                      color: Colors.white,
                    ),
                  )
                : const Icon(Icons.send),
            label: Text(_sending ? 'กำลังส่ง…' : 'ส่งคำขอลา'),
          ),
        ),
      ],
    );
  }
}

class AccountScreen extends StatelessWidget {
  const AccountScreen({
    super.key,
    required this.token,
    required this.name,
    required this.id,
    required this.role,
    required this.locationRequired,
    required this.profileNeedsUpdate,
    required this.identityPending,
    required this.onLogout,
  });
  final String token, name, id, role;
  final bool locationRequired;
  final bool profileNeedsUpdate;
  final bool identityPending;
  final Future<void> Function() onLogout;
  @override
  Widget build(BuildContext context) {
    final status = workIdentityStatus(
      profileNeedsUpdate: profileNeedsUpdate,
      identityPending: identityPending,
      locationRequired: locationRequired,
    );
    final displayName = name.trim().isEmpty ? id : name.trim();
    final displayRole = role.trim().isEmpty ? 'พนักงาน' : role.trim();
    return SafeArea(
      minimum: const EdgeInsets.fromLTRB(16, 10, 16, 8),
      child: LayoutBuilder(
        builder: (context, constraints) => SingleChildScrollView(
          child: ConstrainedBox(
            constraints: BoxConstraints(minHeight: constraints.maxHeight),
            child: IntrinsicHeight(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  const SectionLabel('ข้อมูลการทำงานของฉัน'),
                  const SizedBox(height: 6),
                  Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 14,
                      vertical: 12,
                    ),
                    decoration: BoxDecoration(
                      color: kBrandDeep,
                      borderRadius: BorderRadius.circular(kRadiusSm),
                      boxShadow: kHeroShadow,
                    ),
                    child: Row(
                      children: [
                        CircleAvatar(
                          radius: 21,
                          backgroundColor: Colors.white.withValues(alpha: .18),
                          child: Text(
                            displayName.isEmpty
                                ? '?'
                                : displayName[0].toUpperCase(),
                            style: const TextStyle(
                              color: Colors.white,
                              fontSize: 18,
                              fontWeight: FontWeight.w800,
                            ),
                          ),
                        ),
                        const SizedBox(width: 11),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                displayName,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: const TextStyle(
                                  color: Colors.white,
                                  fontSize: 16,
                                  fontWeight: FontWeight.w800,
                                ),
                              ),
                              const SizedBox(height: 2),
                              Text(
                                '$displayRole · $id',
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(
                                  color: Colors.white.withValues(alpha: .84),
                                  fontSize: 11.5,
                                ),
                              ),
                            ],
                          ),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 8),
                  Row(
                    children: [
                      Expanded(
                        child: _statusCard(
                          'สถานะบัญชี',
                          'ใช้งานอยู่',
                          Icons.person_outline_rounded,
                          const Color(0xFFE8F7EF),
                          const Color(0xFF08764E),
                        ),
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        child: _statusCard(
                          'ข้อมูลส่วนตัว',
                          status.label,
                          status.icon,
                          status.background,
                          status.foreground,
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 8),
                  _locationPolicy(status),
                  if (status.requiresAction) ...[
                    const SizedBox(height: 8),
                    _identityAlert(context, status),
                  ],
                  const SizedBox(height: 10),
                  SoftCard(
                    padding: EdgeInsets.zero,
                    child: Column(
                      children: [
                        if (kShowPayslips) ...[
                          _accountTile(
                            context,
                            Icons.receipt_long_outlined,
                            'สลิปเงินเดือน',
                            'ดูสลิปที่บริษัทออกให้ย้อนหลัง',
                            () => Navigator.of(context).push(
                              MaterialPageRoute<void>(
                                builder: (_) => PayslipsScreen(token: token),
                              ),
                            ),
                          ),
                          const Divider(height: 1, indent: 52),
                        ],
                        _accountTile(
                          context,
                          Icons.badge_outlined,
                          'ข้อมูลส่วนตัว',
                          status.requiresAction
                              ? 'กรอกข้อมูลเพื่อส่งให้ผู้ดูแลตรวจสอบ'
                              : status.detail,
                          () => _identityDialog(context),
                        ),
                        const Divider(height: 1, indent: 52),
                        _accountTile(
                          context,
                          Icons.lock_outline_rounded,
                          'เปลี่ยนรหัสผ่าน',
                          'ใช้รหัสผ่านเดิมเพื่อยืนยัน',
                          () => _changePasswordDialog(context),
                        ),
                        const Divider(height: 1, indent: 52),
                        _accountTile(
                          context,
                          Icons.lock_reset_rounded,
                          'รีเซ็ตรหัสผ่าน',
                          'ขอให้ผู้ดูแลช่วยเมื่อเข้าไม่ได้',
                          () => _requestResetDialog(context),
                        ),
                        const Divider(height: 1, indent: 52),
                        _accountTile(
                          context,
                          Icons.notifications_active_outlined,
                          'การเตือนลงเวลา',
                          'เปิดแจ้งเตือนก่อนเข้างานและให้เช็กเอาต์',
                          () => _reminderDialog(context),
                        ),
                        const Divider(height: 1, indent: 52),
                        _accountTile(
                          context,
                          Icons.phonelink_setup_outlined,
                          'ย้ายไปอุปกรณ์ใหม่',
                          'ล็อกอินเครื่องใหม่ · เครื่องนี้จะถูกออกจากระบบ',
                          () => _deviceMoveDialog(context),
                        ),
                      ],
                    ),
                  ),
                  const Spacer(),
                  OutlinedButton.icon(
                    onPressed: onLogout,
                    style: OutlinedButton.styleFrom(
                      minimumSize: const Size.fromHeight(42),
                      foregroundColor: kDanger,
                      side: const BorderSide(color: Color(0xFFE6C3C3)),
                    ),
                    icon: const Icon(Icons.logout_rounded, size: 18),
                    label: const Text('ออกจากระบบ'),
                  ),
                  const SizedBox(height: 4),
                  Center(
                    child: Text(
                      'เวอร์ชัน $kPwaVersionName',
                      style: const TextStyle(fontSize: 10.5, color: kMuted),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _locationPolicy(WorkIdentityStatus status) => Container(
    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
    decoration: BoxDecoration(
      color: kBrandSoft,
      borderRadius: BorderRadius.circular(kRadiusSm),
      border: Border.all(color: kHair),
    ),
    child: Row(
      children: [
        Icon(
          locationRequired
              ? Icons.location_on_outlined
              : Icons.location_off_outlined,
          color: kBrandDeep,
          size: 18,
        ),
        const SizedBox(width: 8),
        Expanded(
          child: Text(
            'กติกาการลงเวลา · ${status.locationPolicy}',
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: const TextStyle(
              fontSize: 12.5,
              fontWeight: FontWeight.w700,
              color: kInk,
            ),
          ),
        ),
      ],
    ),
  );

  Widget _identityAlert(BuildContext context, WorkIdentityStatus status) =>
      InkWell(
        onTap: () => _identityDialog(context),
        borderRadius: BorderRadius.circular(kRadiusSm),
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 9),
          decoration: BoxDecoration(
            color: status.background,
            borderRadius: BorderRadius.circular(kRadiusSm),
            border: Border.all(color: status.foreground.withValues(alpha: .25)),
          ),
          child: Row(
            children: [
              Icon(
                Icons.info_outline_rounded,
                color: status.foreground,
                size: 18,
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  status.detail,
                  maxLines: 3,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    color: status.foreground,
                    fontSize: 12,
                    fontWeight: FontWeight.w600,
                  ),
                ),
              ),
              Icon(Icons.chevron_right_rounded, color: status.foreground),
            ],
          ),
        ),
      );

  Widget _statusCard(
    String title,
    String value,
    IconData icon,
    Color bg,
    Color fg,
  ) => Container(
    padding: const EdgeInsets.all(12),
    decoration: BoxDecoration(
      color: bg,
      borderRadius: BorderRadius.circular(kRadiusSm),
    ),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Icon(icon, size: 18, color: fg),
        const SizedBox(height: 9),
        Text(title, style: const TextStyle(fontSize: 11.5, color: kMuted)),
        const SizedBox(height: 2),
        Text(
          value,
          maxLines: 2,
          overflow: TextOverflow.ellipsis,
          style: TextStyle(
            fontSize: 13,
            color: fg,
            fontWeight: FontWeight.w800,
          ),
        ),
      ],
    ),
  );

  Widget _accountTile(
    BuildContext context,
    IconData icon,
    String title,
    String? subtitle,
    VoidCallback onTap,
  ) => ListTile(
    onTap: onTap,
    dense: true,
    minVerticalPadding: 2,
    contentPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 1),
    leading: Container(
      width: 32,
      height: 32,
      decoration: BoxDecoration(
        color: kBrandSoft,
        borderRadius: BorderRadius.circular(9),
      ),
      child: Icon(icon, size: 18, color: kBrandDeep),
    ),
    title: Text(
      title,
      style: const TextStyle(fontSize: 13.5, fontWeight: FontWeight.w600),
    ),
    subtitle: subtitle == null
        ? null
        : Text(
            subtitle,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: const TextStyle(fontSize: 11, color: kMuted),
          ),
    trailing: const Icon(Icons.chevron_right_rounded, color: kMuted),
  );

  void _snack(BuildContext context, String msg) {
    if (context.mounted) {
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(msg)));
    }
  }

  Future<void> _reminderDialog(BuildContext context) async {
    await showDialog<void>(
      context: context,
      builder: (context) {
        String perm = pwaNotificationPermission;
        return StatefulBuilder(
          builder: (context, setLocal) {
            final granted = perm == 'granted';
            final denied = perm == 'denied';
            final unsupported = perm == 'unsupported';
            final (String statusText, Color statusColor) = granted
                ? ('เปิดการแจ้งเตือนแล้ว', _greenDeep)
                : denied
                ? ('ถูกปิดไว้ · เปิดสิทธิ์แจ้งเตือนในเบราว์เซอร์', kDanger)
                : unsupported
                ? ('อุปกรณ์/เบราว์เซอร์นี้ยังไม่รองรับ', kMuted)
                : ('ยังไม่ได้เปิด', const Color(0xFFad620d));
            return AlertDialog(
              icon: const Icon(
                Icons.notifications_active_rounded,
                color: _greenDeep,
              ),
              title: const Text(
                'การเตือนลงเวลา',
                style: TextStyle(fontSize: 17),
              ),
              content: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text(
                    'เปิดการแจ้งเตือนเพื่อให้แอปเตือนก่อนถึงเวลาเข้างาน และเตือน'
                    'ให้เช็กเอาต์หลังเลิกงาน ได้ผลดีที่สุดเมื่อเพิ่มแอปไว้บน'
                    'หน้าจอหลัก',
                    style: TextStyle(fontSize: 13, height: 1.4),
                  ),
                  const SizedBox(height: 12),
                  Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 10,
                      vertical: 7,
                    ),
                    decoration: BoxDecoration(
                      color: statusColor.withValues(alpha: .10),
                      borderRadius: BorderRadius.circular(8),
                    ),
                    child: Row(
                      children: [
                        Icon(Icons.circle, size: 9, color: statusColor),
                        const SizedBox(width: 7),
                        Expanded(
                          child: Text(
                            statusText,
                            style: TextStyle(
                              fontSize: 12,
                              fontWeight: FontWeight.w700,
                              color: statusColor,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
              actions: [
                TextButton(
                  onPressed: () => Navigator.pop(context),
                  child: const Text('ปิด'),
                ),
                if (!granted && !denied && !unsupported)
                  FilledButton(
                    onPressed: () async {
                      final r = await requestPwaNotificationPermission();
                      setLocal(() => perm = r);
                    },
                    child: const Text('เปิดการแจ้งเตือน'),
                  ),
              ],
            );
          },
        );
      },
    );
  }

  Future<void> _deviceMoveDialog(BuildContext context) async {
    final go = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        icon: const Icon(Icons.phonelink_setup_rounded, color: kBrandDeep),
        title: const Text('ย้ายไปอุปกรณ์ใหม่', style: TextStyle(fontSize: 17)),
        content: const Text(
          'ติดตั้งแอปบนเครื่องใหม่ แล้วเข้าสู่ระบบด้วยรหัสพนักงานและรหัสผ่านเดิม '
          'ระบบจะออกจากระบบเครื่องนี้ให้อัตโนมัติเพื่อความปลอดภัย\n\n'
          'ต้องการออกจากระบบเครื่องนี้ตอนนี้เลยไหม?',
          style: TextStyle(fontSize: 13, height: 1.4),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: const Text('ไว้ก่อน'),
          ),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: kDanger),
            onPressed: () => Navigator.pop(context, true),
            child: const Text('ออกจากระบบเครื่องนี้'),
          ),
        ],
      ),
    );
    if (go == true) await onLogout();
  }

  Future<void> _identityDialog(BuildContext context) async {
    Map<String, dynamic> current = <String, dynamic>{};
    try {
      current = await BvnApi().identityProfile(token);
    } on BvnApiException catch (e) {
      _snack(context, e.message);
      return;
    } catch (_) {
      _snack(context, 'โหลดข้อมูลไม่สำเร็จ ลองใหม่อีกครั้ง');
      return;
    }
    if (current['pending'] == true) {
      _snack(context, 'ส่งข้อมูลให้ผู้ดูแลตรวจสอบแล้ว');
      return;
    }
    if (!context.mounted) return;
    await showDialog<void>(
      context: context,
      builder: (_) => EmployeeIdentityDialog(
        phone: '${current['phone'] ?? ''}',
        last4: '${current['nationalIdLast4'] ?? ''}',
        onSubmit: (id, phone) async {
          await BvnApi().submitIdentity(
            token: token,
            nationalId: id,
            phone: phone,
          );
          _snack(context, 'ส่งข้อมูลให้ผู้ดูแลตรวจสอบแล้ว');
        },
      ),
    );
  }

  Future<void> _changePasswordDialog(BuildContext context) async {
    final oldPw = TextEditingController(),
        newPw = TextEditingController(),
        again = TextEditingController();
    String? error;
    var saving = false;
    // Validation and the server call happen inside the dialog, so a mistake
    // shows next to the fields and nothing the employee typed is lost.
    final done = await showDialog<bool>(
      context: context,
      barrierDismissible: false,
      builder: (c) => StatefulBuilder(
        builder: (c, setDialog) {
          Future<void> save() async {
            final next = newPw.text.trim();
            String? problem;
            if (oldPw.text.isEmpty) {
              problem = 'กรอกรหัสผ่านเดิม';
            } else if (next.length < 4) {
              problem = 'รหัสผ่านใหม่ต้องยาวอย่างน้อย 4 ตัว';
            } else if (next != again.text.trim()) {
              problem = 'รหัสผ่านใหม่ทั้งสองช่องไม่ตรงกัน';
            } else if (next == oldPw.text) {
              problem = 'รหัสผ่านใหม่ต้องไม่ซ้ำกับรหัสเดิม';
            }
            if (problem != null) {
              setDialog(() => error = problem);
              return;
            }
            setDialog(() {
              saving = true;
              error = null;
            });
            try {
              await BvnApi().changePassword(
                token: token,
                oldPassword: oldPw.text,
                newPassword: next,
              );
              if (c.mounted) Navigator.pop(c, true);
            } on BvnApiException catch (e) {
              setDialog(() {
                saving = false;
                error = e.message;
              });
            } catch (_) {
              setDialog(() {
                saving = false;
                error = 'เชื่อมต่อไม่ได้ ตรวจอินเทอร์เน็ตแล้วลองใหม่';
              });
            }
          }

          return AlertDialog(
            title: const Text('เปลี่ยนรหัสผ่าน'),
            content: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                TextField(
                  controller: oldPw,
                  obscureText: true,
                  enabled: !saving,
                  decoration: const InputDecoration(labelText: 'รหัสผ่านเดิม'),
                ),
                TextField(
                  controller: newPw,
                  obscureText: true,
                  enabled: !saving,
                  decoration: const InputDecoration(
                    labelText: 'รหัสผ่านใหม่',
                    helperText: 'อย่างน้อย 4 ตัว',
                  ),
                ),
                TextField(
                  controller: again,
                  obscureText: true,
                  enabled: !saving,
                  onSubmitted: (_) => saving ? null : save(),
                  decoration: const InputDecoration(
                    labelText: 'พิมพ์รหัสผ่านใหม่อีกครั้ง',
                  ),
                ),
                if (error != null) ...[
                  const SizedBox(height: 12),
                  Text(
                    error!,
                    style: const TextStyle(color: kDanger, fontSize: 13),
                  ),
                ],
              ],
            ),
            actions: [
              TextButton(
                onPressed: saving ? null : () => Navigator.pop(c, false),
                child: const Text('ยกเลิก'),
              ),
              FilledButton(
                onPressed: saving ? null : save,
                child: Text(saving ? 'กำลังบันทึก…' : 'บันทึก'),
              ),
            ],
          );
        },
      ),
    );
    if (done == true && context.mounted) _snack(context, 'เปลี่ยนรหัสผ่านแล้ว');
  }

  Future<void> _requestResetDialog(BuildContext context) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (c) => AlertDialog(
        title: const Text('ขอให้แอดมินรีเซ็ตรหัสผ่าน'),
        content: const Text(
          'ส่งคำขอให้แอดมินออกรหัสผ่านใหม่ให้ แล้วแอดมินจะแจ้งรหัสใหม่กลับมา',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(c, false),
            child: const Text('ยกเลิก'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(c, true),
            child: const Text('ส่งคำขอ'),
          ),
        ],
      ),
    );
    if (ok != true) return;
    try {
      await BvnApi().requestPasswordReset(token);
      _snack(context, 'ส่งคำขอรีเซ็ตรหัสผ่านให้แอดมินแล้ว');
    } catch (e) {
      _snack(context, e.toString());
    }
  }
}

class EmployeeIdentityDialog extends StatefulWidget {
  const EmployeeIdentityDialog({
    super.key,
    required this.phone,
    required this.last4,
    required this.onSubmit,
  });
  final String phone, last4;
  final Future<void> Function(String, String) onSubmit;
  @override
  State<EmployeeIdentityDialog> createState() => _EmployeeIdentityDialogState();
}

class _EmployeeIdentityDialogState extends State<EmployeeIdentityDialog> {
  String id = '';
  late String phone = widget.phone.replaceAll(RegExp(r'[^0-9]'), '');
  bool saving = false;
  String? error;

  Future<void> submit() async {
    if (saving) return;
    setState(() {
      saving = true;
      error = null;
    });
    try {
      await widget.onSubmit(id, phone);
      if (mounted) Navigator.pop(context);
    } catch (e) {
      if (mounted) {
        setState(() {
          saving = false;
          error = e is BvnApiException
              ? e.message
              : 'ส่งข้อมูลไม่สำเร็จ ลองใหม่อีกครั้ง';
        });
      }
    }
  }

  Widget field(
    String label,
    String initial,
    int length,
    String hint,
    ValueChanged<String> update,
  ) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(
          label,
          style: const TextStyle(
            fontSize: 14,
            fontWeight: FontWeight.w600,
            color: kInk,
            height: 1.45,
          ),
        ),
        const SizedBox(height: 6),
        TextFormField(
          initialValue: initial,
          readOnly: saving,
          keyboardType: TextInputType.number,
          textInputAction: length == 13
              ? TextInputAction.next
              : TextInputAction.done,
          inputFormatters: [FilteringTextInputFormatter.digitsOnly],
          maxLength: length,
          style: const TextStyle(fontSize: 16, color: kInk),
          onChanged: (v) => setState(() {
            update(v);
            error = null;
          }),
          decoration: InputDecoration(
            counterText: '',
            hintText: length == 13 && widget.last4.isNotEmpty
                ? '•••• ${widget.last4}'
                : 'กรอก $length หลัก',
          ),
        ),
        const SizedBox(height: 5),
        Text(
          hint,
          style: TextStyle(
            fontSize: 13,
            height: 1.4,
            color: initial.length == length ? const Color(0xff00664f) : kMuted,
          ),
        ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    final state = validateEmployeeIdentity(nationalId: id, phone: phone);
    return PopScope(
      canPop: !saving,
      child: AlertDialog(
        scrollable: true,
        insetPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
        titlePadding: const EdgeInsets.fromLTRB(20, 20, 20, 0),
        contentPadding: const EdgeInsets.fromLTRB(20, 8, 20, 12),
        actionsPadding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
        title: const Text(
          'ยืนยันข้อมูลส่วนตัว',
          style: TextStyle(
            fontSize: 18,
            height: 1.45,
            fontWeight: FontWeight.w700,
            color: kInk,
          ),
        ),
        content: SizedBox(
          width: 380,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Text(
                'ผู้ดูแลจะตรวจสอบข้อมูลก่อนบันทึก',
                style: TextStyle(fontSize: 14, height: 1.5, color: kMuted),
              ),
              const SizedBox(height: 16),
              field(
                'เลขบัตรประชาชน',
                id,
                13,
                state.nationalIdHint,
                (v) => id = v,
              ),
              const SizedBox(height: 16),
              field(
                'เบอร์โทรศัพท์',
                phone,
                10,
                state.phoneHint,
                (v) => phone = v,
              ),
              if (error != null)
                Text(
                  error!,
                  style: TextStyle(color: Theme.of(context).colorScheme.error),
                ),
            ],
          ),
        ),
        actions: [
          TextButton(
            onPressed: saving ? null : () => Navigator.pop(context),
            child: const Text('ยกเลิก'),
          ),
          FilledButton(
            onPressed: state.canSubmit && !saving ? submit : null,
            child: Text(saving ? 'กำลังส่ง…' : 'ส่งให้ตรวจสอบ'),
          ),
        ],
      ),
    );
  }
}

// ---------- Payslips (owner 2026-12-21) ----------
// Hidden by the owner (2026-12-24) until a customer asks for it.
const bool kShowPayslips = false;

String _slipDate(String iso) {
  final d = DateTime.tryParse(iso);
  if (d == null) return iso;
  return '${d.day} ${_thMonths[d.month - 1]} ${d.year + 543}';
}

num _n(Object? v) => v is num ? v : num.tryParse('${v ?? ''}') ?? 0;

class PayslipsScreen extends StatefulWidget {
  const PayslipsScreen({super.key, required this.token});
  final String token;
  @override
  State<PayslipsScreen> createState() => _PayslipsScreenState();
}

class _PayslipsScreenState extends State<PayslipsScreen> {
  late Future<List<Map<String, dynamic>>> _future;
  @override
  void initState() {
    super.initState();
    _future = BvnApi().payslips(widget.token);
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('สลิปเงินเดือน')),
    body: FutureBuilder<List<Map<String, dynamic>>>(
      future: _future,
      builder: (context, snap) {
        if (snap.connectionState != ConnectionState.done) {
          return const Center(child: CircularProgressIndicator());
        }
        if (snap.hasError) {
          return Center(child: Text('โหลดสลิปไม่สำเร็จ: ${snap.error}'));
        }
        final rows = snap.data ?? const [];
        if (rows.isEmpty) {
          return const Center(child: Text('ยังไม่มีสลิปที่ออกให้'));
        }
        return ListView.separated(
          padding: const EdgeInsets.all(12),
          itemCount: rows.length,
          separatorBuilder: (_, _) => const SizedBox(height: 8),
          itemBuilder: (context, i) {
            final r = rows[i];
            return Card(
              child: ListTile(
                title: Text(
                  '${_slipDate('${r['startDate']}')} – ${_slipDate('${r['endDate']}')}',
                  style: const TextStyle(fontWeight: FontWeight.w600),
                ),
                subtitle: Text(r['paid'] == true ? 'จ่ายแล้ว' : 'รอโอน'),
                trailing: Text(
                  '฿${thaiBaht(_n(r['netPay']))}',
                  style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 15),
                ),
                onTap: () => Navigator.of(context).push(
                  MaterialPageRoute<void>(
                    builder: (_) => PayslipDetailScreen(token: widget.token, slip: r),
                  ),
                ),
              ),
            );
          },
        );
      },
    ),
  );
}

class PayslipDetailScreen extends StatelessWidget {
  const PayslipDetailScreen({super.key, required this.token, required this.slip});
  final String token;
  final Map<String, dynamic> slip;

  Widget _row(String label, num amount, {bool minus = false, bool bold = false}) => Padding(
    padding: const EdgeInsets.symmetric(vertical: 6),
    child: Row(
      children: [
        Expanded(child: Text(label, style: TextStyle(fontWeight: bold ? FontWeight.w700 : FontWeight.w400))),
        Text(
          '${minus && amount > 0 ? '-' : ''}${thaiBaht(amount)}',
          style: TextStyle(
            fontWeight: bold ? FontWeight.w700 : FontWeight.w500,
            color: minus && amount > 0 ? Colors.red.shade700 : null,
          ),
        ),
      ],
    ),
  );

  @override
  Widget build(BuildContext context) {
    final s = slip;
    final items = (s['items'] is List ? s['items'] as List : const []).whereType<Map>().toList();
    final leave = _n(s['paidLeaveDays']);
    final outsource = s['outsource'] == true;
    final itemEarn = items.where((i) => i['type'] == 'earning').fold<num>(0, (t, i) => t + _n(i['amount']));
    final itemDed = items.where((i) => i['type'] != 'earning').fold<num>(0, (t, i) => t + _n(i['amount']));
    final base = _n(s['baseGross']) - itemEarn + _n(s['absenceDeduction']) + _n(s['lateDeduction']);
    return Scaffold(
      appBar: AppBar(title: Text(outsource ? 'บิลค่าจ้าง' : 'สลิปเงินเดือน')),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Text(
            '${_slipDate('${s['startDate']}')} – ${_slipDate('${s['endDate']}')}',
            style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w700),
          ),
          Text(
            s['paid'] == true ? 'จ่ายแล้ว ${_slipDate('${s['paidAt']}'.split('T').first)}' : 'รอโอน',
            style: const TextStyle(color: Colors.black54),
          ),
          const SizedBox(height: 12),
          Card(
            child: Padding(
              padding: const EdgeInsets.all(14),
              child: Column(
                children: [
                  _row('ค่าแรงฐาน · ทำงาน ${_n(s['workDays'])} วัน${leave > 0 ? ' + ลาได้รับค่าจ้าง $leave วัน' : ''}', base),
                  if (_n(s['absenceDeduction']) > 0)
                    _row('   หักขาดงาน ${_n(s['absentDays'])} วัน', _n(s['absenceDeduction']), minus: true),
                  if (_n(s['lateDeduction']) > 0)
                    _row('   หักมาสาย ${_n(s['lateMinutes'])} นาที', _n(s['lateDeduction']), minus: true),
                  if (_n(s['otGross']) > 0) _row('ค่าล่วงเวลา (OT)', _n(s['otGross'])),
                  for (final i in items.where((i) => i['type'] == 'earning'))
                    _row('${i['label'] ?? 'รายได้อื่น'}', _n(i['amount'])),
                  _row('เบี้ยขยัน', _n(s['attendanceBonus'])),
                  const Divider(),
                  _row('รวมรายได้', _n(s['grossPay']), bold: true),
                  _row('หักเงินเบิกล่วงหน้า', _n(s['advanceDeduction']), minus: true),
                  if (_n(s['sso']) > 0) _row('ประกันสังคม', _n(s['sso']), minus: true),
                  if (_n(s['wht']) > 0)
                    _row(outsource ? 'หัก ณ ที่จ่าย ${s['whtRate'] ?? ''}%' : 'ภาษีหัก ณ ที่จ่าย', _n(s['wht']), minus: true),
                  for (final i in items.where((i) => i['type'] != 'earning'))
                    _row('${i['label'] ?? 'หักอื่น'}', _n(i['amount']), minus: true),
                  if (_n(s['otherDeduction']) - itemDed > 0.004)
                    _row('หักอื่นๆ', _n(s['otherDeduction']) - itemDed, minus: true),
                  const Divider(),
                  _row('เงินได้สุทธิ', _n(s['netPay']), bold: true),
                ],
              ),
            ),
          ),
          const SizedBox(height: 8),
          const Text(
            'ฉบับเต็มสำหรับพิมพ์ ขอได้จากฝ่ายบุคคล',
            style: TextStyle(color: Colors.black54, fontSize: 12),
          ),
        ],
      ),
    );
  }
}
