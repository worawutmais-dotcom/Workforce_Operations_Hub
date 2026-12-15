import 'package:employee_mobile/attendance_view_state.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('opening OT does not imply attendance', () {
    final day = <String, dynamic>{
      'status': 'holiday_work',
      'checkIn': '',
      'checkOut': '',
    };
    expect(isCompletedAttendance(day), isFalse);
    day['checkIn'] = '08:00';
    expect(isCompletedAttendance(day), isFalse);
    day['checkOut'] = '17:30';
    expect(isCompletedAttendance(day), isTrue);
    expect(isCompletedAttendance({'status': 'normal'}), isFalse);
  });
  test('reloads the month only when attendance data changes', () {
    expect(
      shouldReloadMonthForAttendanceRevision(
        previousRevision: 4,
        currentRevision: 5,
      ),
      isTrue,
    );
    expect(
      shouldReloadMonthForAttendanceRevision(
        previousRevision: 5,
        currentRevision: 5,
      ),
      isFalse,
    );
  });

  test(
    'uses completed attendance location copy instead of a check-in prompt',
    () {
      expect(
        geofenceAttendanceMessage(
          insideAllowedSite: true,
          siteName: 'BlueOsea',
          hasCompletedAttendance: true,
        ),
        'เช็กอินและเช็กเอาต์เรียบร้อยแล้ว',
      );
    },
  );
}
