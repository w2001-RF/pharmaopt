*** Settings ***
Documentation       POS register: ticket, payment, change, customer file, cancellation.
Resource            ../resources/pharmaopt.resource
Suite Setup         Start Browser
Test Setup          Open Fresh App
Test Teardown       Close App


*** Test Cases ***
Cash Sale Gives The Right Change And Appears In Sales
    Login As Manager
    Open Register
    ${name}    ${price}=    Add First Product To Ticket    doliprane    times=2
    Get Element Count    [data-testid=ticket-lines] li    ==    1
    ${total}=    Ticket Total
    Number Should Be    ${total}    ${price * 2}
    Open Payment
    ${due}=    Get Text    [data-testid=amount-due]
    ${due}=    Money To Number    ${due}
    Number Should Be    ${due}    ${total}
    # A USB keypad types straight into the dialog: the first digit replaces the exact amount.
    Keyboard Input    type    500
    ${change}=    Get Text    [data-testid=change-due]
    ${change}=    Money To Number    ${change}
    Number Should Be    ${change}    ${500 - ${total}}
    Confirm Payment
    ${done_change}=    Get Text    [data-testid=done-change]
    ${done_change}=    Money To Number    ${done_change}
    Number Should Be    ${done_change}    ${change}
    Click    [data-testid=new-sale]
    Get Element Count    [data-testid=ticket-lines] li    ==    0
    Go To Route    invoices
    Get Text    [data-testid=kpi-count]    ==    1
    Get Text    [data-testid=sales-table] tbody tr >> nth=0    *=    Payée

Quantity Stepper And Line Removal Update The Total
    Login As Manager
    Open Register
    ${name}    ${price}=    Add First Product To Ticket    doliprane
    Click    [data-testid=ticket-lines] li >> nth=0 >> button[aria-label*="Augmenter"]
    Click    [data-testid=ticket-lines] li >> nth=0 >> button[aria-label*="Augmenter"]
    ${total}=    Ticket Total
    Number Should Be    ${total}    ${price * 3}
    Click    [data-testid=ticket-lines] li >> nth=0 >> button.ghost
    Wait For Elements State    [data-testid=ticket-lines]    detached
    Get Element States    [data-testid=pay]    contains    disabled

Walk-In Customer Cannot Pay On Credit
    Login As Manager
    Open Register
    Add First Product To Ticket
    Open Payment
    Get Element States    .methods button.method >> text="À crédit"    contains    disabled

New Client Created At The Register Can Buy On Credit
    Login As Manager
    Open Register
    Add First Product To Ticket
    Click    [data-testid=choose-client]
    Click    .modal button >> text=/Nouvelle fiche client/i
    Fill Text    .modal form input[required]    Client Robot
    Click    .modal form button[type=submit]
    Get Text    [data-testid=choose-client]    *=    Client Robot
    Open Payment
    Choose Payment Method    À crédit
    Confirm Payment
    Go To Route    invoices
    Get Text    [data-testid=sales-table] tbody tr >> nth=0    *=    Client Robot
    Get Text    [data-testid=sales-table] tbody tr >> nth=0    *=    En attente
    Go To Route    clients
    Get Text    main    *=    Client Robot

Cancelling A Sale Needs A Reason And Keeps It In The List
    Login As Manager
    Open Register
    Add First Product To Ticket
    Open Payment
    Confirm Payment
    Open Latest Sale
    Get Text    [data-testid=invoice-status]    ==    Payée
    Click    [data-testid=cancel-invoice]
    Get Element States    [data-testid=confirm-cancel]    contains    disabled
    Fill Text    [data-testid=cancel-reason]    Erreur de produit
    Click    [data-testid=confirm-cancel]
    Wait For Elements State    [data-testid=cancel-banner]    visible
    Get Text    [data-testid=cancel-banner]    *=    Erreur de produit
    Get Text    [data-testid=invoice-status]    ==    Annulée
    Go To Route    invoices
    Get Text    [data-testid=kpi-count]    ==    0
    Select Options By    select.select    value    cancelled
    Get Element Count    [data-testid=sales-table] tbody tr    ==    1

Owner Saves The Receipt Header And Sees It After Reload
    Login As Manager
    Go To Route    settings/pos
    Wait For Elements State    [data-testid=rights-matrix]    visible
    Get Element States    [data-testid=right-sell-owner]    contains    disabled
    Fill Text    [data-testid=receipt-header]    Pharmacie Robot
    Fill Text    [data-testid=max-discount]    15
    Click    [data-testid=save-pos-settings]
    Wait For Elements State    [data-testid=save-pos-settings]    enabled
    Reload
    Wait For Elements State    [data-testid=rights-matrix]    visible
    Get Property    [data-testid=receipt-header]    value    ==    Pharmacie Robot
    Get Property    [data-testid=max-discount]    value    ==    15
