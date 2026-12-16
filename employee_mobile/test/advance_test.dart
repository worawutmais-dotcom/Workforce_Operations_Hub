import 'dart:convert';

import 'package:employee_mobile/main.dart';
import 'package:employee_mobile/bvn_api.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

void main() {
  testWidgets('employee can request an advance and see its status', (
    tester,
  ) async {
    int submitted = 0;
    final client = MockClient((req) async {
      final p = jsonDecode(utf8.decode(req.bodyBytes));
      if (p['action'] == 'employee_submit_advance') {
        expect(p['amount'], 500);
        expect(p['reason'], 'เดินทาง');
        submitted++;
      }
      return http.Response(
        jsonEncode({
          'ok': true,
          'data': {
            'advances': [
              if (submitted > 0)
                {
                  'advanceId': 'test',
                  'requestDate': '2026-12-16',
                  'reason': 'travel',
                  'amount': 500,
                  'status': 'pending',
                },
            ],
          },
        }),
        200,
      );
    });
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: RequestsPage(
            token: 'test',
            api: BvnApi(client: client),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.text('เบิกเงินล่วงหน้า'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextFormField).first, '0');
    await tester.tap(find.text('ส่งคำขอ'));
    await tester.pumpAndSettle();
    expect(submitted, 0);
    await tester.enterText(find.byType(TextFormField).first, '500');
    await tester.enterText(find.byType(TextFormField).last, 'เดินทาง');
    await tester.tap(find.text('ส่งคำขอ'));
    await tester.pumpAndSettle();
    expect(submitted, 1);
    expect(find.textContaining('500.00'), findsOneWidget);
    expect(find.text('รอตรวจ'), findsOneWidget);
  });
}
