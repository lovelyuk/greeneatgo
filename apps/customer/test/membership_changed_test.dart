import 'package:flutter_test/flutter_test.dart';
import 'package:greeneatgo_customer/main.dart';

// A member who accepts "OO 직원으로 전환" while the app is open gets a new role and company in /me.
// The home card must then ask again whether that company subsidizes vouchers.
void main() {
  test('role or company change is a membership change; anything else is not', () {
    const customer = {'role': 'customer', 'company_id': null, 'voucher_balance': 2};
    const employee = {'role': 'employee', 'company_id': 'c-1', 'voucher_balance': null};
    expect(membershipChanged(customer, employee), isTrue);
    expect(membershipChanged(employee, customer), isTrue);
    expect(membershipChanged(employee, {...employee, 'company_id': 'c-2'}), isTrue);
    expect(membershipChanged(employee, {...employee, 'display_name': '새 이름'}), isFalse);
    expect(membershipChanged(customer, {...customer, 'voucher_balance': 3}), isFalse);
  });
}
