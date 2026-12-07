*** Settings ***
Documentation       Sales journal (quick entry, cancel with reason, history) and catalogue search.
Resource            ../resources/pharmaopt.resource
Suite Setup         Start Browser
Test Setup          Open Fresh App
Test Teardown       Close App


*** Test Cases ***
Journal Records Two Identical Lines And Cancels One With A Reason
    Login As Manager
    Go To Route    journal
    Wait For Elements State    id=je-label    visible
    FOR    ${i}    IN RANGE    2
        Fill Text    id=je-label    Doliprane
        Fill Text    id=je-price    25,50
        Keyboard Key    press    Enter
        Get Property    id=je-label    value    ==    ${EMPTY}
    END
    Get Element Count    .journal-table tbody tr    ==    2
    Click    .row-actions button.danger >> nth=0
    Fill Text    id=cancel-reason    doublon de saisie
    Click    .modal button.btn-danger
    Get Element Count    .journal-table tbody tr    ==    1
    Select Options By    .filters select >> nth=1    value    all
    Click    tr.cancelled .row-actions button >> nth=-1
    Get Text    .history-list    *=    doublon de saisie

Catalogue Search Finds Paracetamol
    Login As Manager
    Go To Route    products
    Wait For Elements State    .product-card >> nth=0    visible    timeout=30s
    Fill Text    .search    paracetamol
    Get Text    .product-card >> nth=0    matches    (?i)parac[ée]tamol
