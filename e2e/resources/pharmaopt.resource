*** Settings ***
Documentation       Shared keywords for the PharmaOpt end-to-end suites.
...
...                 Every test opens a fresh browser context, so it starts with an empty
...                 browser storage: the app copies data/pharmaopt.db into OPFS on first load
...                 (demo accounts, categories, reference catalogue) and the test cannot see
...                 what an earlier test sold or saved.
Library             Browser    timeout=20s
Library             String
Library             Collections


*** Variables ***
${BASE_URL}             http://localhost:5189/
${BROWSER}              chromium
${HEADLESS}             ${TRUE}
${MANAGER_EMAIL}        manager@demo.com
${AGENT_EMAIL}          agent@demo.com
${DEMO_PASSWORD}        demo1234


*** Keywords ***
Start Browser
    [Documentation]    Suite setup: one browser process for the whole suite.
    New Browser    ${BROWSER}    headless=${HEADLESS}

Open Fresh App
    [Documentation]    Test setup: new context (empty storage), French locale, login page.
    New Context    viewport={'width': 1400, 'height': 950}    locale=fr-FR
    New Page    ${BASE_URL}#/login
    Wait For Elements State    input[type=email]    visible    timeout=30s

Close App
    [Documentation]    Test teardown: fail on uncaught page errors, then close the context.
    ${errors}=    Get Page Errors
    Close Context
    Should Be Empty    ${errors}    Uncaught errors on the page: ${errors}

Login As
    [Arguments]    ${email}    ${password}=${DEMO_PASSWORD}
    Fill Text    input[type=email]    ${email}
    Fill Secret    input[type=password]    $password
    Click    button[type=submit]

Login As Manager
    Login As    ${MANAGER_EMAIL}
    Wait Until Url Contains    dashboard

Login As Agent
    Login As    ${AGENT_EMAIL}
    Wait Until Url Contains    dashboard

Go To Route
    [Arguments]    ${route}
    Go To    ${BASE_URL}#/${route}

Wait Until Url Contains
    [Arguments]    ${fragment}    ${timeout}=20s
    Wait For Condition    Url    contains    ${fragment}    timeout=${timeout}

Money To Number
    [Documentation]    "1 041,60 DH" -> 1041.6 (any spaces, comma decimals).
    [Arguments]    ${text}
    ${number}=    Evaluate    float(re.sub(r'[^0-9,]', '', $text).replace(',', '.'))    modules=re
    RETURN    ${number}

Number Should Be
    [Arguments]    ${actual}    ${expected}
    Should Be True    abs(${actual} - ${expected}) < 0.005    ${actual} != ${expected}

Open Register
    Go To Route    invoices/new
    Wait For Elements State    [data-testid=product-tiles] .tile >> nth=0    visible    timeout=30s

Add First Product To Ticket
    [Documentation]    Searches the register and clicks the first sellable tile several times.
    [Arguments]    ${query}=doliprane    ${times}=1
    Fill Text    [data-testid=register-search]    ${query}
    ${tile}=    Set Variable    [data-testid=product-tiles] .tile:not([disabled]) >> nth=0
    Wait For Elements State    ${tile}    visible
    ${name}=    Get Text    ${tile} >> .t-name
    ${price_text}=    Get Text    ${tile} >> .t-price
    ${price}=    Money To Number    ${price_text}
    FOR    ${i}    IN RANGE    ${times}
        Click    ${tile}
    END
    Wait For Elements State    [data-testid=ticket-lines] li    visible
    RETURN    ${name}    ${price}

Ticket Total
    ${text}=    Get Text    [data-testid=ticket-total]
    ${total}=    Money To Number    ${text}
    RETURN    ${total}

Open Payment
    Keyboard Key    press    F9
    Wait For Elements State    [data-testid=confirm-payment]    visible

Choose Payment Method
    [Arguments]    ${label}
    Click    .methods button.method >> text="${label}"

Confirm Payment
    Click    [data-testid=confirm-payment]
    Wait For Elements State    [data-testid=sale-done]    visible    timeout=15s

Open Latest Sale
    Go To Route    invoices
    Wait For Elements State    [data-testid=sales-table] tbody tr >> nth=0    visible
    Click    [data-testid=sales-table] tbody tr >> nth=0
    Wait For Elements State    [data-testid=invoice-status]    visible
