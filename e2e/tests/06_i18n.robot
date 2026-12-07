*** Settings ***
Documentation       Arabic (RTL) interface: direction, translated labels, amounts in DH.
Resource            ../resources/pharmaopt.resource
Suite Setup         Start Browser
Test Setup          Open Fresh App
Test Teardown       Close App


*** Test Cases ***
Switching To Arabic Turns The Layout Right To Left
    Login As Manager
    Select Options By    .language-picker select    value    ar
    Get Attribute    html    dir    ==    rtl
    Get Attribute    html    lang    ==    ar
    Get Text    [data-testid=dashboard-new-sale]    *=    بيع جديد
    Reload
    Get Attribute    html    dir    ==    rtl

Arabic Register Keeps Amounts In DH
    Login As Manager
    Select Options By    .language-picker select    value    ar
    Open Register
    Add First Product To Ticket
    Get Text    [data-testid=ticket-total]    matches    ^\\d[\\d\\s ]*,\\d{2}\\sDH$
